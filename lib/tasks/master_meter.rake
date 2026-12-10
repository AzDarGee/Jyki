# frozen_string_literal: true

require "fileutils"

namespace :master_meter do
  desc "Compile the Rust + C Jyki Master Meter Engine for Rails 8"
  task :compile do
    puts "🪷 Compiling Jyki Engine (C -> Rust -> Ruby)..."
    Dir.chdir(Rails.root.join("ext/master_meter")) do
      sh "cargo build --target wasm32-unknown-unknown --release"
    end
    # source = Rails.root.join("ext", "master_meter", "target", "wasm32-unknown-unknown", "release", "jyki_master_meter.wasm")
    # dest_dir = Rails.root.join("public", "wasm")
    # FileUtils.cp(source, dest_dir)
    puts "✨ Master Meter compiled! Ready for Advaita."
  end
end
