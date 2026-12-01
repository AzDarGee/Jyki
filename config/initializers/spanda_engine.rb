# frozen_string_literal: true

require "fiddle"

module SpandaLoader
  def self.load!
    ext = RbConfig::CONFIG["host_os"] =~ /darwin/ ? "dylib" : "so"
    lib_path = Rails.root.join("ext/spanda_engine/target/release/libspanda_engine.#{ext}")

    unless File.exist?(lib_path)
      Rails.logger.warn("⚠️ SpandaEngine binary not found at #{lib_path}. Run `bin/rails spanda:compile`")
      return false
    end

    handle = Fiddle.dlopen(lib_path.to_s)
    init_fn = Fiddle::Function.new(handle["Init_spanda_engine"], [], Fiddle::TYPE_VOID)
    init_fn.call
    true
  end
end

SpandaLoader.load!