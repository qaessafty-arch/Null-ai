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
