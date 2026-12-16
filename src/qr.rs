use qrcode::render::unicode;
use qrcode::{Color, QrCode};
use std::path::Path;

pub fn generate_svg(data: &str) -> Result<String, String> {
    let code = QrCode::new(data.as_bytes()).map_err(|e| format!("QR encode error: {e}"))?;
    let width = code.width();
    let quiet = 3usize;
    let total = width + quiet * 2;
    let scale = 6usize;
    let dim = total * scale;

    let mut path_data = String::with_capacity(width * width * 8);
    for y in 0..width {
        for x in 0..width {
            if code[(x, y)] == Color::Dark {
                let px = (x + quiet) * scale;
                let py = (y + quiet) * scale;
                path_data.push_str(&format!("M{px},{py}h{scale}v{scale}h-{scale}z"));
            }
        }
    }

    Ok(format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {dim} {dim}" width="{dim}" height="{dim}" shape-rendering="crispEdges"><rect width="{dim}" height="{dim}" rx="12" fill="#F4F1EA"/><path d="{path_data}" fill="#0D0E12"/></svg>"##
    ))
}

pub fn generate_unicode(data: &str) -> Result<String, String> {
    let code = QrCode::new(data.as_bytes()).map_err(|e| format!("QR encode error: {e}"))?;
    let rendered = code
        .render::<unicode::Dense1x2>()
        .dark_color(unicode::Dense1x2::Light)
        .light_color(unicode::Dense1x2::Dark)
        .quiet_zone(true)
        .build();
    Ok(rendered)
}

pub fn save_svg(data: &str, path: &Path) -> Result<(), String> {
    let svg = generate_svg(data)?;
    std::fs::write(path, svg).map_err(|e| format!("Failed saving QR SVG: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_svg_and_unicode() {
        let svg = generate_svg("https://example.trycloudflare.com/r/date-night").unwrap();
        assert!(svg.starts_with("<svg"));
        assert!(svg.contains("<path d="));
        let uni = generate_unicode("https://example.trycloudflare.com/r/date-night").unwrap();
        assert!(uni.lines().count() > 8);
    }
}
