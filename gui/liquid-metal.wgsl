// Liquid-metal curved panel shader for Swarm Board cards.
// Stronger barrel warping + flowing iridescent metal gradient; keeps child alpha.
@fragment
fn fs_main(in: RuneShaderIn) -> @location(0) vec4<f32> {
    let strength = rune_param(0u);
    let c = in.uv * 2.0 - vec2<f32>(1.0);
    let r2 = dot(c, c);

    // Curvature: pincushion warp the panel inward near edges (curved slab, no text clipping).
    let curl = 0.048 * strength;
    let ripple = 0.012 * strength * sin(c.y * 8.0 + u_rune.time * 0.8);
    let warped = c * (1.0 + curl * r2) + vec2<f32>(0.0, ripple);
    let uv = warped * 0.5 + vec2<f32>(0.5);
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) {
        return vec4<f32>(0.0, 0.0, 0.0, 0.0);
    }

    let base = rune_sample_srgb(uv);

    // Flowing liquid-metal gradient: slow diagonal chrome waves with color split.
    let t = u_rune.time * 0.42;
    let wave = uv.x * 2.6 + uv.y * 3.4 + t;
    let wave2 = uv.x * -4.2 + uv.y * 2.1 - t * 0.73;
    let bandA = pow(0.5 + 0.5 * sin(wave * 2.8), 5.0);
    let bandB = pow(0.5 + 0.5 * sin(wave2 * 2.3), 6.0);

    let chromeA = vec3<f32>(0.72, 0.82, 0.96);
    let chromeB = vec3<f32>(0.66, 0.55, 0.88);
    let chromeC = vec3<f32>(0.92, 0.72, 0.48);
    let sheenCol = mix(mix(chromeB, chromeA, 0.5 + 0.5 * sin(wave * 1.7)), chromeC, bandB * 0.6);

    // Edge rim catch-light around the curved surface.
    let rim = smoothstep(0.52, 1.12, r2) * 0.42 * strength;

    let sheen = (bandA * 0.55 + bandB * 0.3) * strength;
    let rgb = base.rgb + sheenCol * sheen * 0.22 * base.a + sheenCol * rim * base.a;
    return rune_from_srgb(vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), base.a));
}
