// fn main() {
//     println!("cargo:rerun-if-changed=meter_dsp.c");
//
//     let mut build = cc::Build::new();
//     build.file("src/jyki_master_meter.c").opt_level(3);
//
//     // When cross-compiling to wasm32-unknown-unknown, ensure C99 math headers aren't blocked
//     if std::env::var("TARGET").unwrap_or_default().contains("wasm32") {
//         build.flag("-ffreestanding");
//     }
//
//     build.compile("meter_dsp");
// }

fn main() {
    println!("cargo:rerun-if-changed=src/jyki_master_meter.c");
    cc::Build::new()
        .file("src/jyki_master_meter.c")
        .opt_level(3)
        .compile("jyki_master_meter");
}