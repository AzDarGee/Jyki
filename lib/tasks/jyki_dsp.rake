# frozen_string_literal: true

namespace :jyki_dsp do
  desc "Compile the signature C23 -> Rust -> Ruby Jyki Backend DSP Engine"
  task :compile do
    puts "🎛 Compiling Jyki Backend DSP Engine (C23 -> Rust cdylib -> Ruby Fiddle)..."
    Dir.chdir(Rails.root.join("ext/jyki_dsp")) do
      sh "cargo build --release"
    end
    puts "✨ Jyki Backend DSP compiled! Ready for real-time Ruby Fiddle & Frontend hookup."
  end

  desc "Run Rust + C23 unit tests for Jyki Backend DSP Engine"
  task :test do
    Dir.chdir(Rails.root.join("ext/jyki_dsp")) do
      sh "cargo test"
    end
  end
end
