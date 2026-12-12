fn main() {
    println!("cargo:rerun-if-changed=src/jyki_dsp_core.c");

    let mut build = cc::Build::new();
    build
        .file("src/jyki_dsp_core.c")
        .opt_level(3)
        .flag_if_supported("-std=c23")
        .flag_if_supported("-Wall")
        .flag_if_supported("-Wextra");

    build.compile("jyki_dsp_core");
}
