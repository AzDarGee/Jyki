#include <math.h>

// Computes instantaneous Dharmic Resonance divided by Ego-Impedance
double compute_instant_spanda(
    double amp1, double phase1,
    double amp2, double phase2,
    double dharma_alignment,
    double vulnerability,
    double ego1, double ego2
) {
    // Clamp ego product to Planck-scale humility to avoid NaN/Inf hardware traps
    const double EPSILON = 1e-6;
    double effective_ego = fmax(ego1 * ego2, EPSILON);

    // Phase coherence: cos(theta_1 - theta_2)
    double phase_sync = cos(phase1 - phase2);

    // Inner product weighted by Dharma + raw vulnerability
    double inner_resonance = (amp1 * amp2 * phase_sync * dharma_alignment) + vulnerability;

    return inner_resonance / effective_ego;
}