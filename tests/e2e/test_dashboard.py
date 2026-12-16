"""End-to-end checks of the dashboard in a real browser (see conftest.py)."""
from conftest import generate_report, load_sample


def test_landing_then_sample_summary(page):
    assert page.locator("h1").count() == 1
    load_sample(page)
    assert page.inner_text("#top-title") == "Summary"
    head = page.inner_text("#ov-banner h2")
    assert head.startswith("Possible bias in 2 of 3 dimensions")
    assert page.locator("#dim-summary .dcard").count() == 3
    assert page.errors == []


def _title(page, text):
    """Pages switch on the browser's hashchange event, a moment after the click: wait for the title."""
    page.wait_for_function("(t) => document.querySelector('#top-title').textContent === t", arg=text, timeout=5000)


def test_sidebar_and_keyboard_navigation(page):
    load_sample(page)
    page.click("#nav-dims a:nth-child(2)"); _title(page, "Age group")
    assert page.evaluate("location.hash") == "#dim-1"
    page.keyboard.press("g"); page.keyboard.press("r"); _title(page, "Report")
    page.click(".side-foot a[data-view=datacheck]"); _title(page, "Data check")
    page.click("#nav a[data-view=overview]"); _title(page, "Summary")
    page.click(".dcard >> nth=2"); _title(page, "Region")
    assert page.errors == []


def test_group_page_charts_and_interaction(page):
    load_sample(page)
    page.evaluate("go('dim-1')"); page.wait_for_timeout(300)
    assert page.evaluate("$('#view-groups').classList.contains('anim')")
    assert page.locator("#dim-chart g.row").count() == 3 and page.locator("#p-odds g.row").count() == 3
    assert page.locator("#p-func circle").count() >= 8
    page.click("#dim-chart g.row >> nth=0")
    assert page.evaluate("state.pin") == "45+" and page.is_visible("#pin-chip")
    page.click("#pin-chip")
    assert page.evaluate("state.pin") is None
    page.set_viewport_size({"width": 1200, "height": 900}); page.wait_for_timeout(400)
    assert not page.evaluate("$('#view-groups').classList.contains('anim')")   # resizing does not replay the animation
    assert page.errors == []


def test_live_fairness_slider_and_reset(page):
    load_sample(page)
    page.evaluate("go('dim-0')"); page.wait_for_timeout(300)
    page.evaluate("const i = $('#live-thr'); i.value = 0.95; i.dispatchEvent(new Event('input'))")
    assert page.evaluate("$('.fl-label').textContent").startswith("Fairness line")
    page.evaluate("$('#live-thr').dispatchEvent(new Event('change'))")
    page.wait_for_function("() => !state.loading && state.data.settings.thr === 0.95")
    assert page.is_visible("#thr-changed") and "fairness line 95%" in page.inner_text("#thr-changed")
    page.click("#thr-changed")
    page.wait_for_function("() => !state.loading && state.data.settings.thr === 0.8")
    assert page.is_hidden("#thr-changed")
    assert page.errors == []


def test_report_saved_reviewed_and_exported(page):
    load_sample(page)
    generate_report(page)
    assert page.evaluate("loadSaved().length") == 1
    page.fill("#reviewer", "Asha"); page.click("#review-form button")
    assert page.evaluate("loadSaved()[0].reviewer") == "Asha"
    with page.expect_download() as dl:
        page.click("#dl-docx")
    assert dl.value.suggested_filename.endswith(".docx")
    page.evaluate("window.print = () => {}")
    page.click("#dl-pdf")
    assert page.locator("#print-root .chart svg").count() == 3
    page.wait_for_timeout(1700)
    assert page.locator("#print-root").count() == 0       # cleaned up after printing
    page.reload(); load_sample(page); page.evaluate("go('report')")
    assert page.locator(".saved-list li").count() == 1
    page.click(".saved-list li [data-open]")
    assert page.is_visible(".saved-open")
    page.click(".saved-list li [data-del]"); page.click(".saved-list li [data-del]")
    assert page.evaluate("loadSaved().length") == 0
    assert page.errors == []


def test_progress_comparison(page):
    load_sample(page)
    page.click("#snap-save")
    assert page.evaluate("loadSnaps().length") == 1
    page.select_option("#dept-select", "Sales"); page.wait_for_function("() => !state.loading")
    page.select_option("#compare-sel", index=1); page.wait_for_timeout(300)
    assert page.locator(".dc-trend").count() == 3 and page.locator(".delta").count() >= 9
    assert page.errors == []


def test_chat_answers(page):
    load_sample(page)
    page.click("#open-chat")
    page.fill("#chat-input", "Which group is most affected?"); page.keyboard.press("Enter")
    page.wait_for_function("() => state.chat.length >= 2 && !state.busy", timeout=20000)
    assert "45+" in page.inner_text("#chat")
    assert page.errors == []


def test_keyboard_access(page):
    load_sample(page)
    page.evaluate("go('dim-0')"); page.wait_for_timeout(300)
    page.focus("#dim-chart g.row")
    assert not page.evaluate("$('#tip').hidden")
    assert "people" in page.get_attribute("#dim-chart g.row", "aria-label")
    page.keyboard.press("Enter")
    assert page.evaluate("state.pin") == "Male" and page.get_attribute("#dim-chart g.row", "aria-pressed") == "true"
    page.evaluate("document.activeElement.blur()")
    page.reload(); page.keyboard.press("Tab")
    assert page.evaluate("document.activeElement.className") == "skip-link"


def test_phone_layout_has_no_sideways_scroll(browser, base_url):
    ctx = browser.new_context(viewport={"width": 390, "height": 844})
    pg = ctx.new_page(); pg.route("**/fonts.g*/**", lambda r: r.abort())
    pg.route("**/_vercel/insights/**", lambda r: r.fulfill(status=200, body="", content_type="text/javascript"))
    pg.goto(base_url); load_sample(pg)
    for view in ("overview", "dim-0", "datacheck", "report"):
        pg.evaluate(f"go('{view}')"); pg.wait_for_timeout(200)
        assert not pg.evaluate("document.documentElement.scrollWidth > innerWidth"), view
    ctx.close()
