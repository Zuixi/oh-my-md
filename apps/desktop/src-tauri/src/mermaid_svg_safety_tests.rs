use super::*;

#[test]
fn rejects_xml_namespace_prefixed_elements_and_unallowed_colon_attributes() {
    let blocked = [
        "<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:s=\"http://www.w3.org/2000/svg\"><s:script>alert(1)</s:script></svg>",
        "<svg xmlns:s=\"http://www.w3.org/2000/svg\"><s:style>@import 'https://evil.example/a.css';</s:style></svg>",
        "<svg><animateColor attributeName=\"fill\" to=\"red\"/></svg>",
        "<svg><use x:href=\"https://evil.example/x.svg#a\"/></svg>",
        "<svg s:onload=\"alert(1)\"></svg>",
        "<svg xmlns:evil=\"http://www.w3.org/1999/xhtml\"></svg>",
    ];
    for svg in blocked {
        assert!(validate_svg(svg).is_err(), "must reject {svg}");
        assert!(!validate_image_svg(svg), "must reject image {svg}");
        assert!(!is_safe_svg(svg, 64 * 1024), "must reject cached {svg}");
    }

    let allowed = "<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\" xml:space=\"preserve\" xml:lang=\"en\" xml:id=\"root\"><defs><circle id=\"dot\" r=\"4\"/></defs><use xlink:href=\"#dot\"/></svg>";
    assert!(validate_svg(allowed).is_ok());
    assert!(validate_image_svg(allowed));
}

#[test]
fn rejects_named_and_unresolved_html_entities_in_css_and_url_attributes() {
    let smuggled = [
        // `&bsol;` decodes to `\`, revealing `\75rl(...)`.
        "<svg><rect style=\"fill: &bsol;75rl(https://evil.example/x.png)\"/></svg>",
        // `&semi;` decodes to `;`.
        "<svg><style>rect { fill: #000&semi; background: url(https://evil.example/x) }</style></svg>",
        // Double-encoded `&amp;bsol;` leaves unresolved `&bsol;` after single decode -> rejected!
        "<svg><rect style=\"fill: &amp;bsol;75rl(https://evil.example/x.png)\"/></svg>",
        // Unresolved HTML5 named entity `&sol;` in CSS or URL attribute -> rejected!
        "<svg><rect style=\"fill: url(https:&sol;&sol;evil.example)\"/></svg>",
        "<svg><use href=\"javascript&amp;colon;alert(1)\"/></svg>",
        "<svg><use xlink:href=\"&Tab;javascript&colon;alert(1)\"/></svg>",
    ];
    for svg in smuggled {
        assert!(
            validate_svg(svg).is_err(),
            "must reject smuggled entity: {svg}"
        );
        assert!(!validate_image_svg(svg), "must reject image SVG: {svg}");
    }
}

#[test]
fn validate_image_svg_rejects_foreign_object_while_validate_svg_keeps_mermaid_labels() {
    let mermaid_fo = "<svg xmlns=\"http://www.w3.org/2000/svg\"><g><foreignObject width=\"80\" height=\"24\"><div>label</div></foreignObject></g></svg>";
    assert!(validate_svg(mermaid_fo).is_ok());
    assert!(is_safe_svg(mermaid_fo, 64 * 1024));
    assert!(
        !validate_image_svg(mermaid_fo),
        "standalone image SVGs must reject <foreignObject>"
    );
    assert!(
        !validate_image_svg("<svg><FOREIGNOBJECT/></svg>"),
        "case-insensitive <FOREIGNOBJECT/> must be rejected"
    );
}
