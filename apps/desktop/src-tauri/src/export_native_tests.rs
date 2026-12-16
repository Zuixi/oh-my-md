use super::*;

const TINY_PDF: &[u8] = b"%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 80 40] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>
endobj
4 0 obj
<< /Length 31 >>
stream
BT /F1 12 Tf 8 16 Td (Hi) Tj ET
endstream
endobj
5 0 obj
<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>
endobj
xref
0 6
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
0000000239 00000 n 
0000000320 00000 n 
trailer << /Size 6 /Root 1 0 R >>
startxref
390
%%EOF
";

fn png_size(png: &[u8]) -> (u32, u32) {
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    (
        u32::from_be_bytes(png[16..20].try_into().unwrap()),
        u32::from_be_bytes(png[20..24].try_into().unwrap()),
    )
}

fn decode_png_rgba(png: &[u8]) -> (u32, u32, Vec<u8>) {
    let decoder = png::Decoder::new(std::io::Cursor::new(png));
    let mut reader = decoder.read_info().expect("valid PNG header");
    let mut buf = vec![0u8; reader.output_buffer_size().expect("valid PNG buffer size")];
    let info = reader.next_frame(&mut buf).expect("valid PNG frame");
    assert_eq!(info.color_type, png::ColorType::Rgba);
    buf.truncate(info.buffer_size());
    (info.width, info.height, buf)
}

fn build_solid_red_pdf(origin_x: f64, origin_y: f64, width: f64, height: f64) -> Vec<u8> {
    let x1 = origin_x + width;
    let y1 = origin_y + height;
    let stream = format!("1 0 0 rg {origin_x} {origin_y} {width} {height} re f\n");
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [{origin_x} {origin_y} {x1} {y1}] /Contents 4 0 R >>"
        ),
        format!(
            "<< /Length {} >>\nstream\n{}endstream",
            stream.len(),
            stream
        ),
    ];
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::with_capacity(objects.len());
    for (index, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n{body}\nendobj\n", index + 1).as_bytes());
    }
    let xref_offset = pdf.len();
    pdf.extend_from_slice(
        format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes(),
    );
    for offset in offsets {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer << /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    pdf
}

fn assert_pixel_is_red(rgba: &[u8], width: u32, x: u32, y: u32) {
    let offset = ((y * width + x) * 4) as usize;
    let [r, g, b, a] = [
        rgba[offset],
        rgba[offset + 1],
        rgba[offset + 2],
        rgba[offset + 3],
    ];
    assert!(
        r > 200 && g < 30 && b < 30 && a == 255,
        "expected red pixel at ({x}, {y}), got rgba=({r}, {g}, {b}, {a})"
    );
}

#[test]
fn rasterize_pdf_to_png_is_one_to_one_at_scale_one() {
    let png = rasterize_pdf_to_png_scaled(TINY_PDF, 80.0, 40.0, 1.0).expect("pdf should rasterize");
    assert_eq!(png_size(&png), (80, 40));
}

#[test]
fn rasterize_pdf_to_png_honors_retina_scale() {
    let png = rasterize_pdf_to_png_scaled(TINY_PDF, 80.0, 40.0, 2.0).expect("pdf should rasterize");
    assert_eq!(png_size(&png), (160, 80));
}

#[test]
fn rasterize_pdf_to_png_scales_content_to_fill_full_bitmap_at_2x_and_3x() {
    let pdf = build_solid_red_pdf(0.0, 0.0, 80.0, 40.0);
    for (scale, expected_w, expected_h) in [(2.0, 160u32, 80u32), (3.0, 240u32, 120u32)] {
        let png = rasterize_pdf_to_png_scaled(&pdf, 80.0, 40.0, scale)
            .expect("colored pdf should rasterize");
        let (w, h, rgba) = decode_png_rgba(&png);
        assert_eq!((w, h), (expected_w, expected_h));
        for (x, y) in [
            (0, 0),
            (w - 1, 0),
            (0, h - 1),
            (w - 1, h - 1),
            (w / 2, h / 2),
        ] {
            assert_pixel_is_red(&rgba, w, x, y);
        }
    }
}

#[test]
fn rasterize_pdf_to_png_handles_nonzero_media_box_origin_at_2x() {
    let pdf = build_solid_red_pdf(10.0, 20.0, 80.0, 40.0);
    let png = rasterize_pdf_to_png_scaled(&pdf, 80.0, 40.0, 2.0)
        .expect("offset-origin pdf should rasterize");
    let (w, h, rgba) = decode_png_rgba(&png);
    assert_eq!((w, h), (160, 80));
    for (x, y) in [
        (0, 0),
        (w - 1, 0),
        (0, h - 1),
        (w - 1, h - 1),
        (w / 2, h / 2),
    ] {
        assert_pixel_is_red(&rgba, w, x, y);
    }
}

#[test]
fn pdf_raster_transform_computes_upscale_and_rejects_degenerate_media_box() {
    let normal = pdf_raster_transform(
        CGRect::new(CGPoint::new(10.0, 20.0), CGSize::new(80.0, 40.0)),
        160.0,
        80.0,
    )
    .expect("valid media box");
    assert_eq!(
        normal,
        PdfRasterTransform {
            scale_x: 2.0,
            scale_y: 2.0,
            translate_x: -10.0,
            translate_y: -20.0,
        }
    );

    assert!(pdf_raster_transform(
        CGRect::new(CGPoint::ZERO, CGSize::new(0.0, 40.0)),
        160.0,
        80.0
    )
    .is_err());
    assert!(pdf_raster_transform(
        CGRect::new(CGPoint::ZERO, CGSize::new(80.0, -1.0)),
        160.0,
        80.0
    )
    .is_err());
    assert!(pdf_raster_transform(
        CGRect::new(CGPoint::ZERO, CGSize::new(f64::NAN, 40.0)),
        160.0,
        80.0
    )
    .is_err());
}

#[test]
fn rasterize_pdf_to_png_rejects_non_pdf() {
    assert!(rasterize_pdf_to_png_scaled(b"not-a-pdf", 80.0, 40.0, 1.0).is_err());
}

#[test]
fn ready_timeout_matches_the_shared_cross_platform_deadline() {
    assert_eq!(
        READY_TIMEOUT,
        Duration::from_secs(EXPORT_READY_TIMEOUT_SECS)
    );
}

#[test]
fn ready_poll_interval_is_one_hundred_ms() {
    assert_eq!(READY_POLL_MS, 100);
}

#[test]
fn cleanup_deadline_fires_before_the_channel_backstop() {
    let cleanup = Duration::from_millis(EXPORT_CLEANUP_MS);
    assert_eq!(
        cleanup,
        Duration::from_secs(EXPORT_TIMEOUT_SECS),
        "cleanup must preserve the previous export deadline"
    );
    assert_eq!(
        EXPORT_CHANNEL_BACKSTOP,
        Duration::from_secs(EXPORT_TIMEOUT_SECS + EXPORT_BACKSTOP_GRACE_SECS)
    );
    assert!(
        cleanup < EXPORT_CHANNEL_BACKSTOP,
        "scheduled cleanup {cleanup:?} must beat the backstop {EXPORT_CHANNEL_BACKSTOP:?}"
    );
}

#[test]
fn take_pending_completes_only_once() {
    let slot: RefCell<Option<u8>> = RefCell::new(Some(1));
    assert_eq!(take_pending(&slot), Some(1));
    assert_eq!(take_pending(&slot), None);
}
