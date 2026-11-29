"""Run against a locally seeded RecruitFlow with Playwright's Python Chromium."""

import argparse
import re

from playwright.sync_api import expect, sync_playwright


def check_cards(page, web_url):
    for width in (375, 768, 1024, 1440):
        page.set_viewport_size({"width": width, "height": 900})
        page.goto(f"{web_url}/vacancies", wait_until="domcontentloaded")
        cards = page.get_by_role("list", name="My jobs", exact=True).get_by_role("article")
        expect(cards.first).to_be_visible()
        assert cards.count() >= 2, "Seed data must include adjacent cards"

        for card in cards.all():
            bounds = card.bounding_box()
            assert bounds
            controls = card.get_by_role("link", name=re.compile(r"^(Open pipeline|Upload CVs):")).all()
            controls.append(card.get_by_role("button", name="More", exact=True))
            for control in controls:
                expect(control).to_be_visible()
                position = control.bounding_box()
                assert position
                assert position["x"] >= bounds["x"] - 1, (width, position, bounds)
                assert position["x"] + position["width"] <= bounds["x"] + bounds["width"] + 1, (
                    width, position, bounds
                )

        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
        print(f"Open Jobs actions fit at {width}px")

    more = cards.first.get_by_role("button", name="More", exact=True)
    more.press("Enter")
    more.press("ArrowDown")
    calibration = cards.first.get_by_role("menuitem", name=re.compile(r"^JD & ATS:"))
    expect(calibration).to_be_focused()
    calibration.press("Escape")
    expect(more).to_be_focused()
    expect(calibration).to_be_hidden()

    more.click()
    calibration.click()
    expect(page.get_by_role("heading", name="Job Description & ATS Calibration", level=1)).to_be_visible()
    assert "calibrate=" in page.url
    expect(page.get_by_role("dialog", name="Job Description & ATS Calibration")).to_have_count(0)
    page.get_by_role("button", name="Back to open jobs").click()
    expect(cards.first).to_be_visible()
    assert "calibrate=" not in page.url


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web-url", default="http://127.0.0.1:5173")
    parser.add_argument("--api-url", default="http://127.0.0.1:3000/api/v1")
    parser.add_argument("--chromium")
    args = parser.parse_args()

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=args.chromium)
        context = browser.new_context()
        login = context.request.post(f"{args.api_url}/auth/login", data={
            "email": "sarah.ahmed@recruitflow.local",
            "password": "Password123!",
        })
        assert login.ok, f"Local seed login failed (HTTP {login.status})"
        check_cards(context.new_page(), args.web_url)
        browser.close()


if __name__ == "__main__":
    main()
