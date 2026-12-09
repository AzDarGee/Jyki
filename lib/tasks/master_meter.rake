# frozen_string_literal: true

namespace :master_meter do
  desc "Compile the Rust + C Jyki Engine for Rails 8"
  task :compile do
    puts "🪷 Compiling Jyki Engine (C -> Rust -> Ruby)..."
    Dir.chdir(Rails.root.join("ext/master_meter")) do
      sh "cargo build --release"
    end
    puts "✨ Master Meter compiled! Ready for Advaita."
  end
end
