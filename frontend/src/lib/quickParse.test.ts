import { describe, expect, it } from "vitest";

import { hashQueryAt, parseQuickTask, projectInText } from "./quickParse";

const PROJECTS = [
  { id: "coco", name: "cocohomes" },
  { id: "app", name: "notes app" },
  { id: "me", name: "me" },
  { id: "metal", name: "metalografica" },
  { id: "form", name: "formació" },
];
const SATURDAY = "2026-12-12";

describe("parseQuickTask", () => {
  it.each([
    ["revisar oferta #cocohomes demà !", { title: "revisar oferta", projectId: "coco", dueOn: "2026-12-13", priority: "high" }],
    ["trucar #me dl !!", { title: "trucar", projectId: "me", dueOn: "2026-12-14", priority: "urgent" }],
    ["fix bug #notesapp ds", { projectId: "app", dueOn: "2026-12-19" }],
    ["curs #formacio 15/01", { projectId: "form", dueOn: "2027-01-15" }],
    ["coses #meta avui", { projectId: "metal", dueOn: SATURDAY }],
    ["entrega 20/12/27", { dueOn: "2027-12-20" }],
    ["hola ! que tal", { title: "hola que tal", priority: "high" }],
  ])("%s", (input, expected) => {
    expect(parseQuickTask(input, PROJECTS, SATURDAY)).toMatchObject(expected);
  });

  it("leaves ambiguous projects and everyday words alone", () => {
    expect(parseQuickTask("el món i la mar #m", PROJECTS, SATURDAY)).toMatchObject({
      title: "el món i la mar #m",
      projectId: null,
      dueOn: null,
    });
  });

  it("rejects impossible dates", () => {
    expect(parseQuickTask("data 31/02 dolenta", PROJECTS, SATURDAY).dueOn).toBeNull();
  });

  it("never schedules a weekday for today", () => {
    expect(parseQuickTask("x ds", PROJECTS, SATURDAY).dueOn).toBe("2026-12-19");
  });
});

describe("hashQueryAt", () => {
  it("finds the #partial under the caret", () => {
    expect(hashQueryAt("fer #coc", 8)).toEqual({ start: 4, query: "coc" });
    expect(hashQueryAt("a#b", 3)).toBeNull();
  });
});

describe("projectInText", () => {
  const projects = [
    { id: "p1", name: "Metalogràfica" },
    { id: "p2", name: "Dot intern" },
    { id: "p3", name: "Dotze" },
    { id: "p4", name: "AB" },
  ];
  it("finds the client named in a meeting title", () => {
    expect(projectInText("Seguiment METALOGRAFICA setmanal", projects)?.id).toBe("p1");
    expect(projectInText("Reunió Dotze", projects)?.id).toBe("p3");
  });
  it("ignores very short names and unrelated titles", () => {
    expect(projectInText("AB testing", projects)).toBeNull();
    expect(projectInText("Dinar", projects)).toBeNull();
  });
});
