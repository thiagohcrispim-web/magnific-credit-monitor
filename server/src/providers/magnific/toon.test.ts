import { describe, expect, it } from "vitest";
import { decodeToon } from "./toon.js";

// Trecho real (encurtado) de uma resposta do creations_search do Magnific.
const SAMPLE = `from: history
items[2]:
  - identifier: huYi33OvqL
    name: "Man's interaction: The man naturally navigates"
    tool: video-generator
    kind: video
    createdAt: "2026-12-04T12:13:26+00:00"
    projectReference: f54fa983-342a-477e-8fba-f55680f7b54d
    liked: false
    model:
      slug: kling-40
      name: Kling 4.0
    metadata:
      prompt: "Animate:\\n- one\\n- two"
      mode: "40"
      duration: 10
      resolution: 1080p
      mediaCollection[2]:
        - type: video
          url: "https://x/y.mp4?token=exp=1~hmac=a"
        - type: frame
          index: 0
      keyframes:
        start:
          creationId: 5jB0T6ZKxe
    webUrl: "https://www.magnific.com/app/creation/huYi33OvqL"
  - identifier: LwaJTIAswO
    name: Reference image
    tool: upload-reference
pagination:
  currentPage: 1
  lastPage: 407
  total: 2034
tags[3]: a,"b, c",3
rows[2]{id,n}:
  x,1
  y,2`;

describe("decodeToon", () => {
  it("lê a resposta do creations_search", () => {
    const r = decodeToon(SAMPLE) as any;
    expect(r.from).toBe("history");
    expect(r.items).toHaveLength(2);
    const v = r.items[0];
    expect(v.identifier).toBe("huYi33OvqL");
    expect(v.name).toBe("Man's interaction: The man naturally navigates");
    expect(v.kind).toBe("video");
    expect(v.createdAt).toBe("2026-12-04T12:13:26+00:00");
    expect(v.liked).toBe(false);
    expect(v.model).toEqual({ slug: "kling-40", name: "Kling 4.0" });
    expect(v.metadata.mode).toBe("40");
    expect(v.metadata.duration).toBe(10);
    expect(v.metadata.resolution).toBe("1080p");
    expect(v.metadata.prompt).toBe("Animate:\n- one\n- two");
    expect(v.metadata.mediaCollection).toEqual([
      { type: "video", url: "https://x/y.mp4?token=exp=1~hmac=a" },
      { type: "frame", index: 0 },
    ]);
    expect(v.metadata.keyframes.start.creationId).toBe("5jB0T6ZKxe");
    expect(v.webUrl).toBe("https://www.magnific.com/app/creation/huYi33OvqL");
    expect(r.items[1]).toEqual({ identifier: "LwaJTIAswO", name: "Reference image", tool: "upload-reference" });
    expect(r.pagination.lastPage).toBe(407);
    expect(r.tags).toEqual(["a", "b, c", 3]);
    expect(r.rows).toEqual([{ id: "x", n: 1 }, { id: "y", n: 2 }]);
  });
});
