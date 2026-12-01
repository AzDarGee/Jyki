use std::slice;

extern "C" {
    fn compute_instant_spanda(
        amp1: f64, phase1: f64,
        amp2: f64, phase2: f64,
        dharma: f64, vuln: f64,
        ego1: f64, ego2: f64,
    ) -> f64;
}

/// Every Samskara moment has 9 f64 values:
/// [dt, a1, p1, a2, p2, dharma, vuln, e1, e2]
const FIELDS_PER_MOMENT: usize = 9;

#[no_mangle]
pub unsafe extern "C" fn spanda_integrate_love_field(
    moments_ptr: *const f64,
    moments_count: usize,
    kappa: f64,
    decay_gamma: f64,
    lila_freq: f64,
    out_ptr: *mut f64, // Expects a 3-element f64 buffer: [magnitude, lila_real, lila_imag]
) {
    if moments_ptr.is_null() || out_ptr.is_null() {
        return;
    }

    let total_floats = moments_count * FIELDS_PER_MOMENT;
    let data = unsafe { slice::from_raw_parts(moments_ptr, total_floats) };
    let out = unsafe { slice::from_raw_parts_mut(out_ptr, 3) };

    let mut accumulated_samskara = 0.0_f64;
    let mut total_time = 0.0_f64;

    for chunk in data.chunks_exact(FIELDS_PER_MOMENT) {
        let dt     = chunk[0];
        let a1     = chunk[1];
        let p1     = chunk[2];
        let a2     = chunk[3];
        let p2     = chunk[4];
        let dharma = chunk[5];
        let vuln   = chunk[6];
        let e1     = chunk[7];
        let e2     = chunk[8];

        let instant_spanda = unsafe {
            compute_instant_spanda(a1, p1, a2, p2, dharma, vuln, e1, e2)
        };

        accumulated_samskara =
            (accumulated_samskara * (-decay_gamma * dt).exp()) + (instant_spanda * dt);
        total_time += dt;
    }

    let magnitude = accumulated_samskara * kappa;
    let lila_real = magnitude * (lila_freq * total_time).cos();
    let lila_imag = magnitude * (lila_freq * total_time).sin();

    out[0] = magnitude;
    out[1] = lila_real;
    out[2] = lila_imag;
}