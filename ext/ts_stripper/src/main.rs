use std::{env, fs, path::Path};
use oxc::allocator::Allocator;
use oxc::codegen::Codegen;
use oxc::parser::Parser;
use oxc::semantic::SemanticBuilder;
use oxc::span::SourceType;
use oxc::transformer::{TransformOptions, Transformer};

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() != 3 {
        eprintln!("Usage: jyki_ts_strip <input.ts> <output.js>");
        std::process::exit(1);
    }

    let src_path = Path::new(&args[1]);
    let out_path = Path::new(&args[2]);
    let source_text = fs::read_to_string(src_path).expect("Failed to read .ts file");

    let allocator = Allocator::default();
    let source_type = SourceType::ts();
    let ret = Parser::new(&allocator, &source_text, source_type).parse();
    if !ret.diagnostics.is_empty() {
        for err in ret.diagnostics {
            eprintln!("❌ TS Parse Error ({}): {:?}", args[1], err);
        }
        std::process::exit(1);
    }

    let mut program = ret.program;
    let scoping = SemanticBuilder::new()
        .build(&program)
        .semantic
        .into_scoping();
    let options = TransformOptions::default();
    let tr = Transformer::new(&allocator, src_path, &options)
        .build_with_scoping(scoping, &mut program);
    if !tr.diagnostics.is_empty() {
        for err in tr.diagnostics {
            eprintln!("❌ TS Transform Error: {:?}", err);
        }
        std::process::exit(1);
    }

    let js_code = Codegen::new().build(&program).code;
    if let Some(parent) = out_path.parent() {
        fs::create_dir_all(parent).ok();
    }
    fs::write(out_path, js_code).expect("Failed to write .js output");
}