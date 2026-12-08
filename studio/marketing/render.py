import base64
import json
from pathlib import Path
import sys

from playwright.sync_api import sync_playwright

INSTALL_COPY = """({ slides, selector }) => {
    const panels = [...document.querySelectorAll(selector)];
    if (panels.length !== slides.length)
        throw new Error("Campaign Book slide count differs from draft");
    for (const [index, panel] of panels.entries()) {
        const fields = [...panel.querySelectorAll("[data-marketing-copy]")];
        const copy = fields.length ? fields : [...panel.querySelectorAll("h1,h2,h3,p")];
        const lines = slides[index].split("\\n");
        if (!copy.length || lines.length > copy.length)
            throw new Error("Campaign Book copy slots differ from draft");
        for (const [index, target] of copy.entries())
            target.textContent = lines[index] || "";
    }
}"""

GEOMETRY = """(selector) => [...document.querySelectorAll(selector)].map((panel) => {
    const bounds = panel.getBoundingClientRect();
    let clearance = Math.max(bounds.width, bounds.height);
    let overflow = panel.scrollWidth > panel.clientWidth || panel.scrollHeight > panel.clientHeight;
    let min_contrast = 21;
    let text_bounds;
    const channels = (value) => value.match(/[\\d.]+/g)?.map(Number) ?? [];
    const luminance = (rgb) => rgb.slice(0, 3).map((value) => {
        const x = value / 255;
        return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
    const contrast = (element) => {
        const foreground = channels(getComputedStyle(element).color);
        for (let parent = element; parent; parent = parent.parentElement) {
            const style = getComputedStyle(parent);
            const background = channels(style.backgroundColor);
            if (style.backgroundImage !== "none" || foreground.length !== 3) return 0;
            if (background.length !== 3 && background[3] !== 0) return 0;
            if (background.length === 4) continue;
            const colors = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
            return (colors[0] + 0.05) / (colors[1] + 0.05);
        }
        return (1.05) / (luminance(foreground) + 0.05);
    };
    const inside = (rect, edge) => Math.min(
        rect.left - edge.left, rect.top - edge.top, edge.right - rect.right, edge.bottom - rect.bottom,
    );
    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const element = node.parentElement;
        if (!node.textContent.trim() || ["STYLE", "SCRIPT"].includes(element.tagName)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rects = [...range.getClientRects()];
        if (!rects.length || getComputedStyle(element).visibility !== "visible") overflow = true;
        for (const rect of rects) {
            const left = rect.left - bounds.left, right = rect.right - bounds.left;
            const top = rect.top - bounds.top, bottom = rect.bottom - bounds.top;
            text_bounds = text_bounds ? {
                left: Math.min(text_bounds.left, left), top: Math.min(text_bounds.top, top),
                right: Math.max(text_bounds.right, right), bottom: Math.max(text_bounds.bottom, bottom),
            } : { left, top, right, bottom };
            clearance = Math.min(clearance, inside(rect, bounds));
            for (let parent = element; parent; parent = parent.parentElement) {
                const style = getComputedStyle(parent);
                const edge = parent.getBoundingClientRect();
                if (style.overflowX !== "visible" && (rect.left < edge.left - 0.5 || rect.right > edge.right + 0.5))
                    overflow = true;
                if (style.overflowY !== "visible" && (rect.top < edge.top - 0.5 || rect.bottom > edge.bottom + 0.5))
                    overflow = true;
                if (parent === panel) break;
            }
        }
        min_contrast = Math.min(min_contrast, contrast(element));
    }
    return {
        clearance, overflow: overflow || clearance < 0, min_contrast,
        frame: { width: bounds.width, height: bounds.height, text_bounds },
    };
})"""


def render(task):
    direct = "html" in task
    width = task.get("width", 1080) if direct else 1080
    height = task.get("height", 1350) if direct else 1080
    if direct:
        html = task["html"]
    else:
        source = Path(task["template"])
        slides = task.get("slides", [""])
        html = source.read_text() if source.suffix == ".html" else (
            f"<style>{source.read_text()}</style><main>" +
            "".join("<section><p data-marketing-copy></p></section>" for _ in slides) +
            "</main>"
        )
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=task["browser"])
        page = browser.new_page(viewport={"width": width, "height": height})
        page.route("**/*", lambda route: route.abort())
        page.set_content(html)
        selector = "[data-marketing-slide]"
        if not direct:
            selector = next(value for value in (
                selector, "main > section", "main",
            ) if page.locator(value).count())
        if not direct and "slides" not in task:
            return page.eval_on_selector_all(selector, """panels => panels.map(panel =>
                panel.querySelectorAll("[data-marketing-copy]").length ||
                panel.querySelectorAll("h1,h2,h3,p").length)""")
        if not page.locator(selector).count():
            raise ValueError("No marketing slide panels found")
        output = Path(task["output"])
        if not direct:
            page.evaluate(INSTALL_COPY, {"slides": slides, "selector": selector})
        if task["format"] == "document":
            page.emulate_media(media="print")
        page.evaluate("document.fonts.ready")
        geometry = page.evaluate(GEOMETRY, selector)
        if task["format"] == "document":
            size = {"width": f"{width}px", "height": f"{height}px"} if direct else {}
            page.pdf(path=output / "slides.pdf", print_background=True, prefer_css_page_size=True, **size)
        else:
            for index, panel in enumerate(page.locator(selector).all(), start=1):
                panel.screenshot(path=output / f"slide-{index:03}.jpg", type="jpeg", quality=95)
        browser.close()
    return geometry


def measure_asset(task):
    asset = Path(task["asset"])
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=task["browser"])
        page = browser.new_page()
        page.route("**/*", lambda route: route.abort())
        data = base64.b64encode(asset.read_bytes()).decode("ascii")
        geometry = page.evaluate("""async ({data, kind}) => {
            const node = document.createElement(kind.startsWith("image/") ? "img" : "video");
            node.src = `data:${kind};base64,${data}`;
            const loaded = new Promise(resolve => {
                node.addEventListener("error", () => resolve(false), {once: true});
                node.addEventListener("load", () => resolve(true), {once: true});
                node.addEventListener("loadedmetadata", () => resolve(true), {once: true});
            });
            document.body.append(node);
            return {clearance: 25, overflow: !(await loaded), min_contrast: 21};
        }""", {"data": data, "kind": task["content_type"]})
        browser.close()
    return geometry


if __name__ == "__main__":
    request = json.load(sys.stdin)
    json.dump(measure_asset(request) if "asset" in request else render(request), sys.stdout)
