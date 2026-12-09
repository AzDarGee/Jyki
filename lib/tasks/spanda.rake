# frozen_string_literal: true

namespace :spanda do
  desc "Compile the Rust + C Spanda Engine for Rails 8"
  task :compile do
    puts "🪷 Compiling Spanda Engine (C -> Rust -> Ruby)..."
    Dir.chdir(Rails.root.join("ext/spanda_engine")) do
      sh "cargo build --release"
    end
    puts "✨ Spanda Engine compiled! Ready for Advaita."
  end
end
