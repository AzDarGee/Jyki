# frozen_string_literal: true

# Overrides `bin/rails generate stimulus <name> [targets...]` to generate TypeScript controllers!
require "rails/generators/named_base"

class StimulusGenerator < Rails::Generators::NamedBase
  source_root File.expand_path("templates", __dir__)

  argument :targets, type: :array, default: [], banner: "target1 target2"

  def create_typescript_controller
    template "controller.ts.tt", "app/typescript/controllers/#{file_name}_controller.ts"
  end

  def compile_typescript_and_update_manifest
    if File.executable?(Rails.root.join("bin/ts-pipeline"))
      say_status :compile, "Transpiling app/typescript/controllers/#{file_name}_controller.ts -> .js", :cyan
      system(Rails.root.join("bin/ts-pipeline").to_s)
    end
    rails_command "stimulus:manifest:update"
  end

  private

  def controller_identifier
    file_name.tr("_", "-")
  end

  def inferred_html_type(target_name)
    case target_name
    when /canvas/i then "HTMLCanvasElement"
    when /input|slider/i then "HTMLInputElement"
    when /select/i then "HTMLSelectElement"
    when /btn|button/i then "HTMLButtonElement"
    when /form/i then "HTMLFormElement"
    else "HTMLElement"
    end
  end
end
