class SpandaSimulatorsController < ApplicationController
  def show
    @result = simulate(default_params)
  end

  def create
    @result = simulate(simulator_params)
    render partial: "result", locals: { result: @result }
  end

  private

  def simulate(p)
    soul_a = Saanskara::LoveEquation::SoulState.new(
      vitality: 1.0, phase: 0.0, ego: p[:ego_a].to_f
    )
    soul_b = Saanskara::LoveEquation::SoulState.new(
      vitality: 1.0, phase: p[:phase_diff].to_f, ego: p[:ego_b].to_f
    )

    Saanskara::LoveEquation
      .new(nishkama_grace: p[:kappa].to_f, neglect_decay: p[:gamma].to_f)
      .add_moment(
        dt: p[:years].to_f,
        soul_a: soul_a,
        soul_b: soul_b,
        dharma: p[:dharma].to_f,
        vulnerability: p[:vulnerability].to_f
      )
      .compute
  end

  def default_params
    { ego_a: 0.5, ego_b: 0.5, phase_diff: 0.1, kappa: 1.2, gamma: 0.01, dharma: 1.5, vulnerability: 0.8, years: 10 }
  end

  def simulator_params
    params.permit(:ego_a, :ego_b, :phase_diff, :kappa, :gamma, :dharma, :vulnerability, :years)
  end
end
