import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NullCore } from "@null/ui";
import { RichText } from "../pages/Assistant.tsx";

afterEach(cleanup);

describe("RichText", () => {
  it("renders model output as text, never as HTML", () => {
    const { container } = render(<RichText text={'<img src=x onerror="alert(1)"> and <script>bad()</script>'} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<img src=x");
  });
  it("renders fenced code and inline code", () => {
    const { container } = render(<RichText text={"Run `ls` now.\n\n```sh\necho hi\n```\n\nDone."} />);
    expect(container.querySelector("p code")?.textContent).toBe("ls");
    expect(container.querySelector("pre")?.textContent).toBe("echo hi\n");
    expect(container.querySelector("pre")?.getAttribute("data-lang")).toBe("sh");
  });
  it("collapses untrusted attachment blocks", () => {
    const { container } = render(<RichText text={'See <attachment name="a.txt">secret stuff</attachment>'} />);
    expect(container.textContent).toBe("See [attachment]");
  });
});

describe("NullCore", () => {
  it("exposes its state to assistive tech", () => {
    const { container } = render(<NullCore state="executing" />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.getAttribute("data-state")).toBe("executing");
    expect(root.getAttribute("aria-label")).toBe("Assistant executing");
  });
});

describe("RichText Markdown subset", () => {
  it("renders headings, ordered and bullet lists, bold and italics as elements", () => {
    const { container } = render(<RichText text={"## Plan\n1. **First** step\n2. Second *carefully*\n\n- a\n- b"} />);
    expect(container.querySelector("h3")?.textContent).toBe("Plan");
    expect(container.querySelectorAll("ol li")).toHaveLength(2);
    expect(container.querySelector("ol strong")?.textContent).toBe("First");
    expect(container.querySelector("ol em")?.textContent).toBe("carefully");
    expect(container.querySelectorAll("ul li")).toHaveLength(2);
  });
  it("does not treat multiplication or file globs as italics", () => {
    const { container } = render(<RichText text={"Compute 2 * 3 * 4 and match *.jpg files"} />);
    expect(container.querySelector("em")).toBeNull();
  });
  it("highlights code without changing its text", () => {
    const code = 'def f(x):\n    return "hi"  # note\n';
    const { container } = render(<RichText text={"```python\n" + code + "```"} />);
    const pre = container.querySelector("pre")!;
    expect(pre.textContent).toBe(code);
    expect(pre.querySelector(".tk-k")?.textContent).toBe("def");
    expect(pre.querySelector(".tk-s")?.textContent).toBe('"hi"');
    expect(pre.querySelector(".tk-c")?.textContent).toBe("# note");
    expect(container.querySelector("figcaption button")?.textContent).toBe("Copy");
  });
});

describe("LiveChart", () => {
  it("waits for two real samples before drawing a line", async () => {
    const { LiveChart } = await import("./LiveChart.tsx");
    const fmt = (v: number) => `${Math.round(v)}%`;
    const one = render(<LiveChart title="CPU" samples={[{ t: Date.now(), v: 12 }]} windowMs={120_000} format={fmt} />);
    expect(one.container.textContent).toContain("Collecting samples");
    expect(one.container.querySelector(".line")).toBeNull();
    cleanup();
    const now = Date.now();
    const two = render(<LiveChart title="CPU" samples={[{ t: now - 2500, v: 10 }, { t: now, v: 30 }]} windowMs={120_000} format={fmt} />);
    expect(two.container.textContent).not.toContain("Collecting samples");
    expect(two.container.querySelector(".line")).not.toBeNull();
    expect(two.getByRole("img").getAttribute("aria-label")).toContain("now 30%");
  });
});
