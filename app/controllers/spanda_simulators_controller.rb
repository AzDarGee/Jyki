# frozen_string_literal: true

class SpandaSimulatorsController < ApplicationController
  DEFAULTS = {
    ego_a: 0.5,
    ego_b: 0.5,
    phase_diff: 0.1,
    kappa: 1.2,
    gamma: 0.01,
    dharma: 1.5,
    vulnerability: 0.8,
    years: 10
  }.freeze

  def show
    @values = DEFAULTS.each_with_object({}) do |(key, default), hash|
      hash[key] = params[key].present? ? params[key].to_f : default
    end

    @result = simulate(@values)

    if turbo_frame_request?
      render partial: "result", locals: { result: @result }
    end
  end

  private

  def simulate(p)
    soul_a = Saanskara::LoveEquation::SoulState.new(
      vitality: 1.0, phase: 0.0, ego: p[:ego_a]
    )
    soul_b = Saanskara::LoveEquation::SoulState.new(
      vitality: 1.0, phase: p[:phase_diff], ego: p[:ego_b]
    )

    Saanskara::LoveEquation
      .new(nishkama_grace: p[:kappa], neglect_decay: p[:gamma])
      .add_moment(
        dt: p[:years],
        soul_a: soul_a,
        soul_b: soul_b,
        dharma: p[:dharma],
        vulnerability: p[:vulnerability]
      )
      .compute
  end
end