# README

#### Install Dependencies
##### Time Estimate - 10 Hours [i7 Quad Core + GPU Card MacPro15]

0. Install Zsh + Rbenv + Ruby + Install Gemfile + Rust/Crate

1. Install Homebrew LLVM (for C -> Wasm32), LLD linker, and PostgreSQL 18
```bash
brew install llvm lld postgresql@18

# WSL2
sudo apt install llvm lld postgresql@18
```

2. Start PostgreSQL 18 in the background
```bash
brew services start postgresql@18

# WSL2
sudo service postgresql start
sudo service postgresql status
sudo service postgresql stop
```

3. Put Homebrew's LLVM (which has wasm32 support!) & Postgres in your PATH
```bash
echo 'export PATH="$(brew --prefix llvm)/bin:$(brew --prefix lld)/bin:$(brew --prefix postgresql@17)/bin:$PATH"' >> ~/.zshrc
exec zsh
```

4. Audio Worklet - Shared Array Buffer
```ruby
def enable_shared_array_buffer_headers!
    response.set_header("Cross-Origin-Opener-Policy", "same-origin")
    response.set_header("Cross-Origin-Embedder-Policy", "credentialless")
    response.set_header("Cross-Origin-Resource-Policy", "same-origin")
end
```
5. Install Cargo + Grass
```aiignore
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
cargo install grass
```

# Helpers

Login to postgres18
```
psql postgres
```

List db's
```
\l+
```

Create SOLID DBs
```bash
bin/rails runner "load 'db/queue_schema.rb'"
bin/rails runner "load 'db/cable_schema.rb'"
bin/rails runner "load 'db/cache_schema.rb'"
```

When making bin/<file_name> files, make sure to run:
```bash
ruby -i -pe 'gsub(/\r$/, "")' bin/<file_name>

# Example
ruby -i -pe 'gsub(/\r$/, "")' bin/css-pipeline
chmod +x bin/css-pipeline
```



# Example Styling Hierarchy
```aiignore
app/assets/scss/
├── application.scss          # The Sutradhara (Entry point — ONLY contains @use statements!)
│
├── abstracts/                # Zero CSS output! Pure SCSS variables, maps, functions, mixins
│   ├── _index.scss           # @forward barrel file so any component only needs `@use "../abstracts" as *;`
│   ├── _tokens.scss          # Core design tokens (spacing, z-indices, DAW grid math, easing curves)
│   ├── _mixins.scss          # Reusable layout/hardware-acceleration/glassmorphism mixins
│   └── _functions.scss       # Custom SCSS math/color functions
│
├── themes/                   # Your Ragas / Visual Moods (Navarasa of the UI)
│   ├── _index.scss           # Forwards all themes
│   ├── _theme_engine.scss    # Mixin that turns an SCSS theme map into CSS custom properties
│   ├── _midnight_studio.scss # Default Dark DAW theme
│   ├── _saffron_dusk.scss    # High-contrast warm creative theme
│   └── _ottawa_frost.scss    # Crisp daylight / studio light theme
│
├── base/                     # PWA shell, viewport locking, scrollbars, typography
│   ├── _index.scss
│   ├── _pwa_shell.scss       # overscroll-behavior: none, user-select: none, touch-action rules
│   └── _scrollbars.scss      # Ultra-thin custom DAW scrollbars
│
└── components/               # Your SPA / DAW UI modules
    ├── _index.scss
    ├── _daw_canvas.scss      # Timeline, grid, playhead, waveform containers
    ├── _transport_bar.scss   # Play, stop, BPM, time signature HUD
    ├── _mixer_rack.scss      # Channel strips, meters, faders, rotary knobs
    └── _floating_modals.scss # Command palette, synth patches, settings drawers
```


## Connect to Saanskara Server Local SupaBase
Spin up a SupaBase resource. Select connect to a predefined coolify network.

Find the uid of the supabase-db container:
```
docker ps | grep supabase-db
```

Find the docker uid for the postgres db for supabase and run:
```
docker exec -i supabase-db-<uid> psql -U supabase_admin -d postgres -c "
  GRANT ALL ON SCHEMA public TO postgres;
  GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO postgres;
  GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO postgres;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO postgres;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres;
"
```

Run this as well:
```
docker exec -i supabase-db-<uid> psql -U supabase_admin -d postgres -c "
  ALTER ROLE postgres WITH SUPERUSER CREATEDB;
  GRANT ALL ON SCHEMA public TO postgres;
"
```

Add the environment variables in production:
```
database:
  prod_local_supabase:
    host: supabase-db-<uid>
    port: <port>
    username: <username>
    database: <database_name>
    password: <password>
```

Push the changes to your branch and restart the SupaBase resource.



# Synth Sounds
### Settings: 
Zygo Zayano - [{root_hz: 20.0Hz, jawari_buzz: 1.00, resonance: 0.00}]
Self Educate - [{root_hz: 128Hz, jawari_buzz: 0.17, tarab: 0.56, drive: 1.7x, meend: 36ms, gain: 1.25, saptak: +0, morph: 0}]


#### Lyrix Ideas

C assumes the programmer is an enlightened Rishi who never makes mistakes, never forgets a byte, and desires total liberation (Moksha) from training wheels.

Rust enforces Ahimsa (non-violence) toward memory at compile time.

Let Ruby handle memory management, C never calls malloc or free, elimiting 90% of C bugs.

