import { expect, it } from "vitest";
import { bedrockTemplate, type TemplateMirror, type TemplateRotation } from "./load-block.ts";
import { templatePosition, templateStructure, templateYaw } from "./template-contents.ts";

const rotations: TemplateRotation[] = ["none", "clockwise_90", "180", "counterclockwise_90"];
const mirrors: TemplateMirror[] = ["none", "front_back", "left_right"];

it("keeps an entity inside the block it stands in for every rotation and mirror (#1067)", () => {
  for (const rotation of rotations) for (const mirror of mirrors) {
    const block = templatePosition([2, 5, 1], rotation, mirror, 0), entity = templatePosition([2.25, 5.5, 1.75], rotation, mirror, 1);
    expect(entity.map(Math.floor), `${rotation} ${mirror}`).toEqual(block);
  }
});

it("turns blocks within the volume that Bedrock fills", () => {
  const size = [3, 1, 2] as const;
  for (const rotation of rotations) for (const mirror of mirrors) {
    const corners = [0, 2].flatMap(x => [0, 1].map(z => templatePosition([x, 0, z], rotation, mirror, 0)));
    const {dx, dz} = bedrockTemplate(size, rotation, mirror);
    expect([Math.min(...corners.map(([x]) => x)), Math.min(...corners.map(([, , z]) => z))], `${rotation} ${mirror}`).toEqual([dx, dz]);
  }
});

it("turns the yaw with the template", () => {
  expect(rotations.map(rotation => templateYaw(30, rotation, "none"))).toEqual([30, 120, -150, -60]);
  expect(mirrors.map(mirror => templateYaw(30, "none", mirror))).toEqual([30, -30, 150]);
});

it("loads the structure without frames when entities are ignored, and the turned one when mirrored (#1196)", () => {
  const frames = {withoutFrames: "je2be:template_a", mirrored: "je2be:template_b"};
  expect(templateStructure("probe:room", undefined, true, "left_right")).toBe("probe:room");
  expect(templateStructure("probe:room", frames, true, "left_right")).toBe("je2be:template_a");
  expect(templateStructure("probe:room", frames, false, "front_back")).toBe("je2be:template_b");
  expect(templateStructure("probe:room", frames, false, "none")).toBe("probe:room");
  expect(templateStructure("probe:room", {withoutFrames: "je2be:template_a"}, false, "front_back")).toBe("probe:room");
});
