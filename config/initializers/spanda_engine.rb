# frozen_string_literal: true

require "fiddle"

module SpandaLoader
  def self.load!
    ext = RbConfig::CONFIG["host_os"] =~ /darwin/ ? "dylib" : "so"
    lib_path = Rails.root.join("ext/spanda_engine/target/release/libspanda_engine.#{ext}")

    if File.exist?(lib_path)
      handle = Fiddle.dlopen(lib_path.to_s)
      c_fn = Fiddle::Function.new(
        handle["spanda_integrate_love_field"],
        [
          Fiddle::TYPE_VOIDP,  # moments_ptr (*const f64)
          Fiddle::TYPE_SIZE_T, # moments_count (usize)
          Fiddle::TYPE_DOUBLE, # kappa (f64)
          Fiddle::TYPE_DOUBLE, # decay_gamma (f64)
          Fiddle::TYPE_DOUBLE, # lila_freq (f64)
          Fiddle::TYPE_VOIDP   # out_ptr (*mut f64)
        ],
        Fiddle::TYPE_VOID
      )

      define_native_engine!(c_fn)
      Rails.logger.info("🪷 SpandaEngine loaded ZERO-DEPENDENCY Native C+Rust binary from #{lib_path}")
      return true
    end

    Rails.logger.warn("⚠️ Native binary not found at #{lib_path}. Using Ruby fallback until `bin/rails spanda:compile`.")
    define_fallback!
  rescue => e
    Rails.logger.error("⚠️ Failed to load native SpandaEngine (#{e.message}). Using Ruby fallback.")
    define_fallback!
  end

  def self.define_native_engine!(c_fn)
    Object.send(:remove_const, :SpandaEngine) if Object.const_defined?(:SpandaEngine)

    mod = Module.new do
      define_singleton_method(:backend) { :native_rust_c }

      define_singleton_method(:integrate_love_field) do |moments, kappa, decay_gamma, lila_freq|
        # Pack nested array of moments into a contiguous 64-bit float C buffer
        flat_input = moments.flatten.pack("d*")
        # Allocate 24 bytes (3 x f64) for the output [magnitude, lila_real, lila_imag]
        out_buffer = "\0" * (3 * 8)

        c_fn.call(
          flat_input,
          moments.length,
          kappa.to_f,
          decay_gamma.to_f,
          lila_freq.to_f,
          out_buffer
        )

        out_buffer.unpack("d3")
      end
    end

    Object.const_set(:SpandaEngine, mod)
  end

  def self.define_fallback!
    return if Object.const_defined?(:SpandaEngine)

    mod = Module.new do
      def self.backend
        :ruby_fallback
      end

      def self.integrate_love_field(moments, kappa, decay_gamma, lila_freq)
        accumulated_samskara = 0.0
        total_time = 0.0
        epsilon = 1e-6

        moments.each do |(dt, a1, p1, a2, p2, dharma, vuln, e1, e2)|
          effective_ego = [ e1 * e2, epsilon ].max
          phase_sync = Math.cos(p1 - p2)
          instant_spanda = ((a1 * a2 * phase_sync * dharma) + vuln) / effective_ego

          accumulated_samskara = (accumulated_samskara * Math.exp(-decay_gamma * dt)) + (instant_spanda * dt)
          total_time += dt
        end

        magnitude = accumulated_samskara * kappa
        lila_real = magnitude * Math.cos(lila_freq * total_time)
        lila_imag = magnitude * Math.sin(lila_freq * total_time)

        [ magnitude, lila_real, lila_imag ]
      end
    end

    Object.const_set(:SpandaEngine, mod)
  end
end

SpandaLoader.load!
