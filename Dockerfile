# syntax=docker/dockerfile:1
# check=error=true

ARG RUBY_VERSION=4.1.0-preview1

# ============================================================================
# STAGE 1: Pure C99 Clay + NanoVG Synth Builder (Uses the EXACT local script!)
# ============================================================================
FROM emscripten/emsdk:3.1.73 AS wasm-build

WORKDIR /app
ENV VENDOR_DIR="/vendor_clay_nvg" \
    WASM_OUT_DIR="/out"

# 1. Pre-cache Clay + NanoVG + libnvg.a once in its own Docker layer
RUN mkdir -p "$VENDOR_DIR" "$WASM_OUT_DIR" && \
    curl -fsSL https://raw.githubusercontent.com/nicbarker/clay/main/clay.h -o "$VENDOR_DIR/clay.h" && \
    git clone --depth 1 https://github.com/memononen/nanovg.git "$VENDOR_DIR/nanovg" && \
    emcc -O3 -c "$VENDOR_DIR/nanovg/src/nanovg.c" -I"$VENDOR_DIR/nanovg/src" -o "$VENDOR_DIR/nanovg.o" && \
    emar rcs "$VENDOR_DIR/libnvg.a" "$VENDOR_DIR/nanovg.o"

# 2. Run the EXACT SAME script you use locally! Zero drift between local & Coolify!
COPY bin/build-synths ./bin/build-synths
COPY ext/jyki_synths/ ./ext/jyki_synths/
COPY bin/build_master_meter ./bin/build_master_meter
COPY ext/master_meter ./ext/master_meter
RUN chmod +x ./bin/build-synths && ./bin/build-synths --force && \
    chmod +x ./bin/build_master_meter && ./bin/build_master_meter --force

# ============================================================================
# STAGE 2: Rails Base Image
# ============================================================================
FROM docker.io/library/ruby:$RUBY_VERSION-slim AS base

WORKDIR /rails

RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y curl libjemalloc2 libvips libffi8 postgresql-client && \
    ln -s /usr/lib/$(uname -m)-linux-gnu/libjemalloc.so.2 /usr/local/lib/libjemalloc.so && \
    rm -rf /var/lib/apt/lists /var/cache/apt/archives

ENV RAILS_ENV="production" \
    BUNDLE_DEPLOYMENT="1" \
    BUNDLE_PATH="/usr/local/bundle" \
    BUNDLE_WITHOUT="development" \
    LD_PRELOAD="/usr/local/lib/libjemalloc.so"

# ============================================================================
# STAGE 3: Throw-away Build Stage (Cached Rust + Grass + Bundler!)
# ============================================================================
FROM base AS build

RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y build-essential git libffi-dev libpq-dev libvips libyaml-dev pkg-config && \
    ARCH="$(uname -m)" && \
    case "$ARCH" in \
      x86_64|amd64) GRASS_TARGET="x86_64-unknown-linux-musl" ;; \
      aarch64|arm64) GRASS_TARGET="aarch64-unknown-linux-musl" ;; \
      *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;; \
    esac && \
    curl -fsSL "https://github.com/cargo-bins/cargo-quickinstall/releases/download/grass-0.13.4/grass-0.13.4-${GRASS_TARGET}.tar.gz" | tar -xzf - -C /usr/local/bin grass && \
    chmod +x /usr/local/bin/grass && \
    # Install Rust BEFORE `COPY . .` so Docker caches Rust across deploys!
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal && \
    /root/.cargo/bin/rustup target add wasm32-unknown-unknown && \
    rm -rf /var/lib/apt/lists /var/cache/apt/archives

ENV PATH="/root/.cargo/bin:${PATH}"

# Install application gems
COPY vendor/* ./vendor/
COPY Gemfile Gemfile.lock ./

RUN bundle install && \
    rm -rf ~/.bundle/ "${BUNDLE_PATH}"/ruby/*/cache "${BUNDLE_PATH}"/ruby/*/bundler/gems/*/.git && \
    bundle exec bootsnap precompile -j 1 --gemfile

# Copy application code & all compiled C99 WASM synths from Stage 1
COPY . .
COPY --from=wasm-build /out/* ./public/wasm/

RUN bundle exec rails spanda:compile && \
    bundle exec rails master_meter:compile

RUN bundle exec bootsnap precompile -j 1 app/ lib/

RUN SECRET_KEY_BASE_DUMMY=1 ./bin/rails assets:precompile && \
    rm -rf public/assets/*.scss public/assets/*/*.scss

# ============================================================================
# STAGE 4: Final Ultra-Lean App Image
# ============================================================================
FROM base

RUN groupadd --system --gid 1000 rails && \
    useradd rails --uid 1000 --gid 1000 --create-home --shell /bin/bash
USER 1000:1000

COPY --chown=rails:rails --from=build "${BUNDLE_PATH}" "${BUNDLE_PATH}"
COPY --chown=rails:rails --from=build /rails /rails

ENTRYPOINT ["/rails/bin/docker-entrypoint"]
EXPOSE 80
CMD ["./bin/thrust", "./bin/rails", "server"]

