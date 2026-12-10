# frozen_string_literal: true
require "rails/generators/named_base"

class SynthGenerator < Rails::Generators::NamedBase
  source_root File.expand_path("templates", __dir__)

  def create_c_synth_source
    template "synth.c.tt", "ext/jyki_synths/#{file_name}.c"
  end

  def create_stimulus_controller
    if Dir.exist?(Rails.root.join("app/typescript/controllers"))
      template "controller.js.tt", "app/typescript/controllers/#{file_name}_controller.ts"
    else
      template "controller.js.tt", "app/javascript/controllers/#{file_name}_controller.js"
    end
  end

  def create_view_partial
    template "partial.html.erb.tt", "app/views/shared/_#{file_name}_synth.html.erb"
  end

  def compile_synth_wasm
    say_status :wasm, "Compiling ext/jyki_synths/#{file_name}.c via bin/build-synths...", :green
    system(Rails.root.join("bin/build-synths").to_s)
    say_status :ready, "Drop <%= render 'shared/#{file_name}_synth' %> into any view and git push to Coolify!", :cyan
  end

  private

  def camel_module_name
    file_name.split("_").map(&:capitalize).join
  end

  def dash_name
    file_name.tr("_", "-")
  end
end# frozen_string_literal: true

