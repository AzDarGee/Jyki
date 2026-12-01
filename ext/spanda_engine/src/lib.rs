use magnus::{function, prelude::*, Error, Ruby};

extern "C" {
    fn compute_instant_spanda(
        amp1: f64, phase1: f64,
        amp2: f64, phase2: f64,
        dharma: f64, vuln: f64,
        ego1: f64, ego2: f64,
    ) -> f64;
}

/// Integrates Samskara moments over time with Nishkama Karma grace (kappa)
/// and Lila harmonic oscillation.
fn integrate_love_field(
    moments: Vec<(f64, f64, f64, f64, f64, f64, f64, f64, f64)>,
    kappa: f64,
    decay_gamma: f64,
    lila_freq: f64,
) -> (f64, f64, f64) {
    let mut accumulated_samskara = 0.0_f64;
    let mut total_time = 0.0_f64;

    for (dt, a1, p1, a2, p2, dharma, vuln, e1, e2) in moments {
        let instant_spanda = unsafe {
            compute_instant_spanda(a1, p1, a2, p2, dharma, vuln, e1, e2)
        };
        accumulated_samskara =
            (accumulated_samskara * (-decay_gamma * dt).exp()) + (instant_spanda * dt);
        total_time += dt;
    }

    let magnitude = accumulated_samskara * kappa;
    // Euler's Lila Oscillation: e^(i * omega * t) = cos(omega*t) + i*sin(omega*t)
    let lila_real = magnitude * (lila_freq * total_time).cos();
    let lila_imag = magnitude * (lila_freq * total_time).sin();

    (magnitude, lila_real, lila_imag)
}

#[magnus::init]
fn init(ruby: &Ruby) -> Result<(), Error> {
    let module = ruby.define_module("SpandaEngine")?;
    module.define_singleton_method(
        "integrate_love_field",
        function!(integrate_love_field, 4),
    )?;
    Ok(())
}