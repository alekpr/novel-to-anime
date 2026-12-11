import { Types } from "mongoose";
import { beforeEach, expect, it, vi } from "vitest";
import { runShortDramaPrompt } from "../src/services/shortDramaPrompt.service.js";
import { characterImageKey, outfitImageKeys, propImageKey } from "../src/utils/imageReferenceKeys.js";
import { validAudioReferenceBindings } from "../src/utils/videoClipInputs.js";
import { videoPromptStructure } from "../src/utils/videoPromptLanguage.js";
import { buildSendFormData, clipAudioSlots, clipImageSlots } from "../web/src/features/video/clipReferences.js";
import type { Character, Clip, PropObject } from "../web/src/lib/api.js";

const db = vi.hoisted(() => ({
  characters: vi.fn(), locations: vi.fn(), shots: vi.fn(), scenes: vi.fn(),
  props: vi.fn(), project: vi.fn(), save: vi.fn(), generate: vi.fn(), workspace: vi.fn(),
  neighbor: vi.fn(), boundaryShot: vi.fn(), episode: vi.fn(), adjacentEpisode: vi.fn(),
}));
vi.mock("../src/models/Character.js", () => ({ Character: { find: db.characters } }));
vi.mock("../src/models/Episode.js", () => ({ Episode: { findById: db.episode, findOne: db.adjacentEpisode } }));
vi.mock("../src/models/Location.js", () => ({ Location: { find: db.locations } }));
vi.mock("../src/models/Shot.js", () => ({ Shot: { find: db.shots, findOne: db.boundaryShot } }));
vi.mock("../src/models/Scene.js", () => ({ Scene: {
  find: db.scenes, updateOne: db.save,
  findOne: db.neighbor,
} }));
vi.mock("../src/models/PropObject.js", () => ({ PropObject: { find: db.props } }));
vi.mock("../src/models/Project.js", () => ({ Project: { findById: db.project } }));
vi.mock("../src/llm/client.js", () => ({ callStructured: db.generate }));
vi.mock("../web/src/features/images/imageResourceStore.js", () => ({ inspectImageWorkspace: db.workspace }));

beforeEach(() => {
  vi.resetAllMocks();
  db.episode.mockReturnValue({ lean: async () => null });
});

it('keeps two outfit images for each changing character without treating them as extra people', async () => {
  const [sceneId, projectId, episodeId, aId, bId] = Array.from({ length: 5 }, () => new Types.ObjectId());
  const cast = [aId, bId].map((id, i) => ({ _id: id, name: i ? 'Niran' : 'Mali', outfits: [
    { name: 'Before', description: 'Blue shirt' }, { name: 'After', description: 'Silver coat' },
  ] }));
  const keys = cast.map(character => outfitImageKeys({ ...character, _id: String(character._id) }));
  db.characters.mockReturnValue({ lean: async () => cast });
  db.locations.mockReturnValue({ lean: async () => [] });
  db.shots.mockReturnValue({ sort: () => ({ lean: async () => [{ _id: new Types.ObjectId(), order: 1, durationSec: 4,
    characterIds: [aId, bId], direction: {}, dialogue: [] }] }) });
  db.scenes.mockReturnValue({ select: () => ({ lean: async () => [] }) });
  db.neighbor.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => null }) }) });
  db.project.mockReturnValue({ select: () => ({ lean: async () => null }) });
  db.save.mockResolvedValue({ matchedCount: 1 });
  db.generate.mockImplementation(async ({ schema, user }) => {
    const input = JSON.parse(user);
    expect(input.outfitChanges).toHaveLength(2);
    return { data: schema.parse({ overview: 'Two friends transform.', references: input.references.map((ref: { subject: number; name: string; role: string }) => ({
      subject: ref.subject, description: ref.role === 'extra' ? 'Silver coat reference.' : 'A person in a blue shirt.',
    })), shots: [{ order: 1, direction: 'Their clothing changes into silver coats.', environmentalActivity: 'A curtain moves softly.' }] }) };
  });
  await runShortDramaPrompt({ _id: sceneId, projectId, episodeId, characterIds: [aId, bId], updatedAt: new Date(),
    sceneCode: 'EP01-S01', order: 1, estDurationSec: 4, shotsApproved: true, clips: [], dramaBeat: {
      wardrobe: cast.map((character, i) => ({ characterId: character._id, outfit: 'Before', outfitKey: keys[i][0] })),
      outfitChanges: cast.map((character, i) => ({ characterId: character._id, fromKey: keys[i][0], toKey: keys[i][1] })),
    } });
  const clip: Clip = db.save.mock.calls[0][1].$set.clips[0];
  expect(clip.referenceSlots?.map(slot => slot.resourceKey)).toEqual([keys[0][0], keys[1][0], keys[0][1], keys[1][1]]);
  expect(clip.videoPrompt).toContain('OUTFIT CHANGES');
  expect(clip.videoPrompt.match(/same person/g)).toHaveLength(2);
  expect(clip.videoPrompt).not.toContain('Keep the following wardrobe throughout the clip');
});

it.each([false, true])("uses the explicitly selected wardrobe even with a legacy shot reference (shared = %s)", async singleImageReference => {
  const [sceneId, projectId, episodeId, characterId] = Array.from({ length: 4 }, () => new Types.ObjectId());
  const character = { _id: characterId, name: "Mali", singleImageReference, outfits: [
    { name: "Home", description: "Ivory shirt" }, { name: "Travel", outfitPrompt: "Blue linen jacket with gold buttons" },
  ] };
  const [oldKey, newKey] = outfitImageKeys({ ...character, _id: String(characterId) });
  const card = { lean: async () => [character] };
  db.characters.mockReturnValue({ ...card, select: () => card });
  db.locations.mockReturnValue({ lean: async () => [] });
  db.shots.mockReturnValue({ sort: () => ({ lean: async () => [{
    _id: new Types.ObjectId(), order: 1, durationSec: 4, characterIds: [characterId], direction: {}, dialogue: [],
  }] }) });
  db.scenes.mockReturnValue({ select: () => ({ lean: async () => [] }) });
  db.neighbor.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => null }) }) });
  db.project.mockReturnValue({ select: () => ({ lean: async () => null }) });
  db.save.mockResolvedValue({ matchedCount: 1 });
  db.generate.mockImplementation(async ({ schema, user }) => {
    const input = JSON.parse(user);
    expect(input.references).toHaveLength(1);
    expect(input.references[0].selectedWardrobe).toBe("Blue linen jacket with gold buttons");
    return { data: schema.parse({
      overview: "Mali arrives.", references: [{ subject: 1, characterName: "Mali", description: "A young woman." }],
      shots: [{ order: 1, direction: "Mali arrives.", environmentalActivity: "Soft room ambience continues." }],
    }) };
  });
  await runShortDramaPrompt({
    _id: sceneId, projectId, episodeId, characterIds: [characterId], updatedAt: new Date(),
    sceneCode: "EP01-S01", order: 1, estDurationSec: 4, shotsApproved: true, clips: [],
    dramaBeat: { wardrobe: [{ characterId, outfit: "Travel", outfitKey: newKey }] },
    shotReferenceKeys: [oldKey],
  });
  const clip: Clip = db.save.mock.calls[0][1].$set.clips[0];
  expect(clip.referenceSlots?.map(slot => slot.resourceKey)).toEqual([singleImageReference ? characterImageKey(String(characterId)) : newKey]);
  expect(clip.videoPrompt).toContain("Wardrobe for <Subject 1>: Blue linen jacket with gold buttons");
  expect(clip.videoPrompt.includes("Use the picture for facial identity only")).toBe(singleImageReference);
});

it.each(["prop", "extra", undefined])("rebuilds a stale prompt using the saved Step 4 picture selection (%s) and the on-camera line", async role => {
  const [sceneId, projectId, episodeId, characterId, locationId, propId] = Array.from({ length: 6 }, () => new Types.ObjectId());
  const key = propImageKey(String(propId));
  const prop = { _id: propId, name: "Envelope", visualPrompt: "Ivory envelope", referenceOnly: role === "extra" };
  db.characters.mockReturnValue({ lean: async () => [{ _id: characterId, name: "Mali", appearanceBlock: "Old outfit" }] });
  db.locations.mockReturnValue({ lean: async () => [] });
  db.props.mockReturnValue({ select: () => ({ lean: async () => [prop] }) });
  db.shots.mockReturnValue({ sort: () => ({ lean: async () => [{
    _id: new Types.ObjectId(), order: 1, durationSec: 4, direction: {}, characterIds: [characterId], propIds: [propId],
    dialogue: [{ speakerId: characterId, lineTh: "เปิดดูสิ", reviewed: true }],
  }] }) });
  db.scenes.mockReturnValue({ select: () => ({ lean: async () => [] }) });
  db.neighbor.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => null }) }) });
  db.project.mockReturnValue({ select: () => ({ lean: async () => null }) });
  db.save.mockResolvedValue({ matchedCount: 1 });
  const speaker = role ? 2 : 1;
  db.generate.mockImplementation(async ({ schema, user }) => {
    const input = JSON.parse(user);
    expect(input.references.at(-1)).toMatchObject({ subject: speaker, picture: false });
    expect(input.references.at(-1).description).not.toContain("Old outfit");
    expect(input.shots[0].dialogue[0]).toMatchObject({ subject: speaker, originalLine: "เปิดดูสิ" });
    return { data: schema.parse({
      overview: "A request.", blocking: "Mali stands beside the desk.", soundAndEditing: "Quiet room tone.",
      references: input.references.map(({ subject, name }: { subject: number; name: string }) => ({ subject, description: name })),
      shots: [{ order: 1, direction: "Mali turns her head.", environmentalActivity: "Soft room ambience continues.", spokenDelivery: [{ lineNumber: 1, language: "Thai", cue: "" }] }],
    }) };
  });
  await runShortDramaPrompt({
    _id: sceneId, projectId, episodeId, locationId, characterIds: [characterId], updatedAt: new Date(),
    sceneCode: "EP03-S05", order: 5, estDurationSec: 4, shotsApproved: true,
    clips: [{ promptVersion: 7, videoPrompt: "Saved prompt before the Ref change", stale: true }],
    dramaBeat: { entry: "At the desk", exit: "Mali turns" }, shotReferenceKeys: role ? [key] : [],
  });
  const clip: Clip = db.save.mock.calls[0][1].$set.clips[0];
  expect(clip).toMatchObject({ promptVersion: 8, stale: false });
  expect(clip.referenceSlots?.map(slot => slot.resourceKey)).toEqual(role ? [key] : []);
  expect(clip.referenceSlots?.map(slot => slot.role)).toEqual(role ? [role] : []);
  expect(clip.videoPrompt).toContain(`<Subject ${speaker}> (S1): <d>[Thai] เปิดดูสิ</d>`);
  expect(clip.videoPrompt.match(/<Picture \d+>/g) ?? []).toEqual(role ? ["<Picture 1>"] : []);
});

it("rejects a short-drama prompt with ten shot references before calling the model", async () => {
  const [sceneId, projectId, episodeId, ...propIds] = Array.from({ length: 13 }, () => new Types.ObjectId());
  db.characters.mockReturnValue({ lean: async () => [] });
  db.locations.mockReturnValue({ lean: async () => [] });
  db.shots.mockReturnValue({ sort: () => ({ lean: async () => [{
    _id: new Types.ObjectId(), order: 1, durationSec: 4, direction: {}, characterIds: [], propIds, dialogue: [],
  }] }) });
  db.scenes.mockReturnValue({ select: () => ({ lean: async () => [] }) });
  db.neighbor.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => null }) }) });
  db.project.mockReturnValue({ select: () => ({ lean: async () => null }) });
  db.props.mockReturnValue({ select: () => ({ lean: async () => propIds.map((_id, i) => ({ _id, name: `Prop ${i}` })) }) });

  await expect(runShortDramaPrompt({
    _id: sceneId, projectId, episodeId, characterIds: [], updatedAt: new Date(),
    sceneCode: "EP01-S01", order: 1, estDurationSec: 4, shotsApproved: true, clips: [],
    dramaBeat: { entry: "A desk", exit: "A book opens" },
  })).rejects.toThrow("สูงสุด 9 รูป");
  expect(db.generate).not.toHaveBeenCalled();
  expect(db.save).not.toHaveBeenCalled();
});

it("binds shot props to H3 Picture slots and resolves only the actual speaker's uploaded audio", async () => {
  const [projectId, sceneId, episodeId, speakerId, listenerId, locationId, propId] =
    Array.from({ length: 7 }, () => new Types.ObjectId());
  const outfit = { name: "Raincoat", description: "Blue raincoat" };
  const prop = { _id: propId, name: "Envelope", visualPrompt: "Ivory paper envelope" };
  const direction = { blocking: "On the desk", performance: "", cut: "", backgroundActivity: "" };
  const localCutState = "มาลียังยกมือขวาที่ถือซอง นิรันดร์ยืนชิดโต๊ะฝั่งตรงข้าม";
  const localCutTranslation = "<Subject 1> still holds the envelope in her raised right hand; <Subject 2> stands across the desk.";
  const editedEnding = "นิรันดร์ยังยืนข้างโต๊ะ มาลีถือซองในมือขวา";
  const portraitFraming = { layout: "over-the-shoulder", focusCharacterNames: ["Mali"], placement: "Mali beyond the listener's shoulder" };
  const cameraSetup = { focalLengthMm: 65, framing: "medium close-up", subjectDistanceM: 1.25, depthOfField: "หน้ามาลีชัด ฉากหลังนุ่ม" };
  const tone = "กดเสียงตรงคำว่าเปิดเพื่อเร่งให้อีกฝ่ายตัดสินใจ";
  const actionDuringSpeech = "มาลีชูซองขึ้นตรงคำแรก";
  const narrativePurpose = "เร่งให้นิรันดร์ตัดสินใจว่าจะเปิดซองไหม";
  const cameraMovement = "ดันกล้องเข้าจากข้ามไหล่นิรันดร์ตอนมาลีชูซอง จบที่หน้ามาลีกับซองในเฟรมเดียว";
  const cameraMotion = "As Mali lifts the envelope, move in from over Niran's shoulder and end with her face and the envelope in the same frame.";
  const shot = { _id: new Types.ObjectId(), order: 1, durationSec: 4, direction, characterIds: [speakerId, listenerId] };
  db.characters.mockReturnValue({ lean: async () => [
    { _id: speakerId, name: "มาลี", outfits: [outfit], voice: { audioReference: "ref.wav" } },
    { _id: listenerId, name: "นิรันดร์", aliases: ["Niran"], voice: { audioReference: "listener.wav" } },
  ] });
  db.locations.mockReturnValue({ lean: async () => [{ _id: locationId, name: "Office" }] });
  db.shots.mockReturnValue({ sort: () => ({ lean: async () => [
    { ...shot, direction: { ...direction, endBlocking: localCutState, cut: "ตัดหลังจบบทพูด" }, narrativePurpose, cameraMovement, cameraMovementType: "push-in", sfx: "เสียงซองกระดาษเสียดสี",
      cameraSetup, portraitFraming, propIds: [propId, propId], dialogue: [{ speakerId, lineTh: "เปิดดูสิ", tone, actionDuringSpeech, reviewed: true }] },
    { ...shot, _id: new Types.ObjectId(), order: 2, dialogue: [], action: "มาลีชูซองให้เห็น",
      camera: "กล้องเลื่อนตามมือที่ชูซอง", direction: { ...direction, carryIn: "มือขวามาลียังชูซองอยู่", endBlocking: editedEnding } },
  ] }) });
  db.scenes.mockReturnValue({ select: () => ({ lean: async () => [] }) });
  const endBlocking = "ทั้งสองยืนชิดกันข้างโต๊ะ มาลีถือซองไว้ที่มือขวา";
  const priorEpisodeId = new Types.ObjectId();
  db.episode.mockReturnValue({ lean: async () => ({ projectId, number: 2 }) });
  db.adjacentEpisode.mockImplementation(({ number }) => ({ select: () => ({ lean: async () => number === 1 ? { _id: priorEpisodeId } : null }) }));
  db.neighbor.mockImplementation(({ episodeId: id }) => ({ sort: () => ({ select: () => ({
    lean: async () => String(id) === String(priorEpisodeId) ? {
      _id: new Types.ObjectId(), sceneCode: "EP01-S01", locationId, timeOfDay: "กลางวัน", shotsApproved: true,
      characterIds: [speakerId, listenerId], dramaBeat: { exit: "มาลีอยู่ข้างประตู" },
    } : null,
  }) }) }));
  db.boundaryShot.mockReturnValue({ sort: () => ({ select: () => ({
    lean: async () => ({ cameraAngle: "frontal", direction: { endBlocking } }),
  }) }) });
  db.props.mockReturnValue({ select: () => ({ lean: async () => [prop] }) });
  db.project.mockReturnValue({ select: () => ({ lean: async () => null }) });
  db.save.mockResolvedValue({ matchedCount: 1 });
  db.generate.mockImplementation(async ({ schema, repair }) => {
    const output = {
    overview: "An envelope changes hands.", blocking: "Both characters stand at the desk.",
    openingBlocking: "Both already stand close beside the desk, and <Subject 1> holds the envelope in her right hand.",
    soundAndEditing: "Paper rustles.",
    references: ["Blue raincoat", "Brown coat", "Office", "Ivory envelope"]
      .map((description, i) => ({ subject: i + 1, description, ...(i === 0 ? { characterName: "Mali" } : {}) })),
    shots: [
      { order: 1, direction: "Across the desk, <Subject 1>'s face is clear. The <Subject 4> is in her hand.", environmentalActivity: "A curtain shifts slightly in the background.", cameraMotion,
        endBlocking: localCutTranslation,
        depthOfField: "Keep Mali’s face sharp against a soft background.",
        sound: "The envelope rustles as she lifts it.", cut: "Cut to the listener after Mali finishes the line.",
        spokenDelivery: [{
        lineNumber: 1, language: "Thai", cue: "Give “เปิด” more weight to prompt a decision", actionDuringSpeech: "<Subject 1> lifts the envelope while speaking.",
      }] },
      { order: 2, direction: "Niran watches.", environmentalActivity: "The curtain continues to shift.", carryIn: "The envelope continues upward in her right hand.", spokenDelivery: [] },
    ],
    };
    const engineering = { ...output, shots: [
      { ...output.shots[0], direction: "Set the camera 2.2 meters above the ground." },
      output.shots[1],
    ] };
    const missingOpening = { ...output, openingBlocking: '' };
    const issue = schema.safeParse(missingOpening);
    expect(issue.success).toBe(false);
    const openingRepair = repair(missingOpening, issue.error!.issues);
    expect(openingRepair).toBeDefined();
    expect(JSON.parse(openingRepair.user).previousEndBlocking).toBe(endBlocking);
    expect(schema.safeParse(openingRepair.merge({ openingBlocking: output.openingBlocking })).success).toBe(true);
    expect(schema.safeParse({ ...output, references: output.references.map((ref, index) => index >= 2 ? { ...ref, wardrobe: "" } : ref) }).success).toBe(true);
    expect(repair(missingOpening, [{ path: ['shots', 0, 'order'] }])).toBeUndefined();
    expect(schema.safeParse({ ...output, shots: [{ ...output.shots[0], environmentalActivity: '' }, output.shots[1]] }).success).toBe(false);
    expect(schema.safeParse(engineering).error?.issues[0]).toMatchObject({ path: ["shots", 0, "direction"] });
    expect(schema.safeParse({ ...output, shots: [{ ...output.shots[0], cameraMotion: "" }, output.shots[1]] }).error?.issues)
      .toContainEqual(expect.objectContaining({ path: ["shots", 0, "cameraMotion"] }));
    expect(schema.safeParse({ ...output, shots: [{ ...output.shots[0], endBlocking: "" }, output.shots[1]] }).error?.issues)
      .toContainEqual(expect.objectContaining({ path: ["shots", 0, "endBlocking"] }));
    return { data: schema.parse(output) };
  });

  await runShortDramaPrompt({
    _id: sceneId, projectId, episodeId, locationId, characterIds: [speakerId, listenerId], updatedAt: new Date(),
    sceneCode: "EP02-S01", order: 1, timeOfDay: "กลางวัน", estDurationSec: 8, shotsApproved: true,
    dramaBeat: { entry: "ทั้งสองเดินเข้าหากัน", exit: "A quiet reaction", continuesPrevious: false }, clips: [],
  });

  expect(db.props).toHaveBeenCalledWith({ projectId, _id: { $in: [String(propId)] } });
  const input = JSON.parse(db.generate.mock.calls[0][0].user);
  expect(input.previousEndBlocking).toBe(endBlocking);
  expect(input.previousEpisodeClosingClip).toBe("EP01-S01");
  expect(input.opening).toBeUndefined();
  expect(input.references[0]).toMatchObject({ subject: 1, sourceCharacterName: "มาลี", name: "มาลี · Raincoat" });
  expect(input.references[1]).toMatchObject({ subject: 2, sourceCharacterName: "นิรันดร์", characterName: "Niran" });
  expect(input.references.at(-1)).toMatchObject({ subject: 4, role: "prop", description: expect.stringContaining("Ivory paper envelope") });
  expect(input.shots.map((item: { propSubjects: number[] }) => item.propSubjects)).toEqual([[4], []]);
  expect(input.shots[0].portraitFraming).toEqual(portraitFraming);
  expect(input.shots[0].cameraSetup).toEqual({ focalLengthMm: 65, framing: "medium close-up", depthOfField: cameraSetup.depthOfField });
  expect(input.shots[0]).toMatchObject({ narrativePurpose, cameraMovement, sfx: "เสียงซองกระดาษเสียดสี" });
  expect(input.shots[0].dialogue[0]).toMatchObject({ originalLine: "เปิดดูสิ", tone, actionDuringSpeech });
  expect(input.ending).toBe(editedEnding);
  expect(input.shots[1]).toMatchObject({ action: "มาลีชูซองให้เห็น", camera: "กล้องเลื่อนตามมือที่ชูซอง",
    direction: { carryIn: "มือขวามาลียังชูซองอยู่", endBlocking: editedEnding },
    blockingToTranslate: { carryIn: "มือขวามาลียังชูซองอยู่" } });

  const clip: Clip = db.save.mock.calls[0][1].$set.clips[0];
  expect(clip.referenceSlots?.at(-1)).toEqual({ index: 4, name: "Envelope", role: "prop", resourceKey: propImageKey(String(propId)) });
  expect(clip.videoPrompt).toContain("<Subject 4>: <Picture 4>[Ivory envelope]");
  expect(clip.videoPrompt).toContain("<Subject 1>: <Picture 1>[Mali, Blue raincoat]");
  expect(clip.videoPrompt).toContain("<Subject 2>: <Picture 2>[Niran, Brown coat]");
  expect(clip.videoPrompt).not.toContain("Props in frame:");
  expect(clip.videoPrompt).toContain("Across the desk, <Subject 1>'s face is clear.");
  expect(clip.videoPrompt.match(/As Mali lifts the envelope, move in/g)).toHaveLength(1);
  expect(clip.videoPrompt).toContain(cameraMotion);
  expect(clip.videoPrompt).toContain("65 mm medium close-up.");
  expect(clip.videoPrompt).not.toContain("1.25 m");
  expect(clip.videoPrompt).toContain("Focus: Keep Mali’s face sharp against a soft background.");
  const firstShot = clip.videoPrompt.indexOf("\n\n[Shot 1]");
  const secondShot = clip.videoPrompt.indexOf("\n\n[Shot 2]");
  expect(clip.videoPrompt.slice(firstShot, secondShot)).toContain("Both already stand close beside the desk");
  expect(clip.videoPrompt.slice(firstShot, secondShot)).toContain(`Blocking at cut: ${localCutTranslation}`);
  expect(clip.videoPrompt.slice(secondShot)).toContain(`Blocking at start: ${localCutTranslation}\nAction in progress: The envelope continues upward in her right hand.`);
  expect(clip.videoPrompt.slice(secondShot)).not.toContain("Opening continuity:");
  expect(clip.videoPrompt).toContain("During the line, <Subject 1> lifts the envelope while speaking.");
  expect(clip.videoPrompt).toContain("Sound: The envelope rustles as she lifts it.");
  expect(clip.videoPrompt.indexOf("Cut to the listener after Mali finishes the line.")).toBeGreaterThan(clip.videoPrompt.indexOf("เปิดดูสิ</d>"));
  expect(clip.videoPrompt).toContain("Vocal direction: Give “เปิด” more weight to prompt a decision. During the line,");
  expect(clip.videoPrompt).toContain("A curtain shifts slightly in the background.");
  expect(clip.videoPrompt).toContain("The curtain continues to shift.");
  expect(clip.audioReferenceSlots).toEqual([{ index: 1, subject: 1, characterId: String(speakerId), name: "มาลี" }]);
  expect(clip.videoPrompt).toContain("AUDIO REFERENCES\n<Audio 1>: <Subject 1> (S1), voice reference.");
  expect(validAudioReferenceBindings(clip.videoPrompt, clip.audioReferenceSlots!)).toBe(true);
  expect(validAudioReferenceBindings(clip.videoPrompt.replace("<Audio 1>: <Subject 1>", "<Audio 1>: <Subject 2>"), clip.audioReferenceSlots!)).toBe(false);
  expect(clip.videoPrompt).toContain("<d>[Thai] เปิดดูสิ</d>");
  expect(clip.speakerCharacterIds).toEqual([String(speakerId)]);

  const resources = {
    chars: [
      { _id: String(speakerId), name: "Mali", outfits: [outfit], voice: { audioReference: "ref.wav" } },
      { _id: String(listenerId), name: "Niran", voice: { audioReference: "ref.mp3" } },
    ] as Character[],
    locs: [],
    props: [{ ...prop, _id: String(propId) }] as PropObject[],
  };
  expect(clipImageSlots(clip, resources)[0].key).toBe(outfitImageKeys(resources.chars[0])[0]);
  expect(clipImageSlots(clip, resources).at(-1)?.key).toBe(propImageKey(String(propId)));
  const attached = [{ index: 1, charId: String(speakerId), name: "มาลี", audioRef: "ref.wav" }];
  expect(clipAudioSlots(clip, resources).attached).toEqual(attached);
  expect(clipAudioSlots({ ...clip, speakerCharacterIds: undefined, audioReferenceSlots: undefined }, resources).attached)
    .toEqual([{ ...attached[0], name: "Mali" }]);

  const pictureSlots = clipImageSlots(clip, resources);
  db.workspace.mockResolvedValue({ references: Object.fromEntries(pictureSlots.map(slot => [
    slot.key!, { status: "ready", refUpdated: false, file: new File(["image"], slot.role + ".png") },
  ])) });
  const fetchAudio = vi.fn(async () => new Response("voice"));
  vi.stubGlobal("fetch", fetchAudio);
  try {
    await expect(buildSendFormData(clip, String(projectId), resources)).rejects.toThrow("กดอัปเดต Ref สำหรับ Picture 1");
    db.workspace.mockResolvedValue({ references: Object.fromEntries(pictureSlots.map(slot => [
      slot.key!, { status: "ready", refUpdated: true, file: new File(["image"], slot.role + ".png") },
    ])) });
    const form = await buildSendFormData(clip, String(projectId), resources);
    expect(Array.from(form.keys())).toEqual(["promptVersion", "picture-1", "picture-2", "picture-3", "picture-4", `audio-${speakerId}`]);
    expect(form.get("picture-4")).toHaveProperty("name", "prop.png");
    expect(form.get(`audio-${speakerId}`)).toHaveProperty("name", `${speakerId}.wav`);
    expect(fetchAudio).toHaveBeenCalledExactlyOnceWith(`/api/characters/${speakerId}/audio-reference`);
    await expect(buildSendFormData(clip, String(projectId), { ...resources, chars: resources.chars.slice(1) }))
      .rejects.toThrow("Audio 1");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps a phone caller's dialogue and audio reference without asking for the caller's picture", async () => {
  const [sceneId, projectId, episodeId, callerId, listenerId] = Array.from({ length: 5 }, () => new Types.ObjectId());
  db.characters.mockReturnValue({ lean: async () => [
    { _id: callerId, name: "Fern", voice: { audioReference: "fern.wav" } }, { _id: listenerId, name: "Father" },
  ] });
  db.locations.mockReturnValue({ lean: async () => [] });
  db.shots.mockReturnValue({ sort: () => ({ lean: async () => [{
    _id: new Types.ObjectId(), order: 1, durationSec: 4, direction: {}, characterIds: [listenerId],
    sfx: "เสียงเครื่องยนต์เดินเบา",
    dialogue: [
      { speakerId: callerId, lineTh: "หนูขอเลือกเอง", reviewed: true, audioSource: "phone", actionDuringSpeech: "พ่อกำโทรศัพท์แน่นขึ้น" },
      { speakerId: listenerId, lineTh: "พ่อเข้าใจ", reviewed: true },
    ],
  }] }) });
  db.scenes.mockReturnValue({ select: () => ({ lean: async () => [] }) });
  db.neighbor.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => null }) }) });
  db.project.mockReturnValue({ select: () => ({ lean: async () => null }) });
  db.save.mockResolvedValue({ matchedCount: 1 });
  db.generate.mockImplementation(async ({ schema, user }) => {
    const input = JSON.parse(user);
    if (input.shot_1_line_1) {
      expect(input).toEqual({ shot_1_line_1: {
        originalLine: "หนูขอเลือกเอง", actionDuringSpeech: "พ่อกำโทรศัพท์แน่นขึ้น", translate: ["actionDuringSpeech"],
      } });
      expect(schema.safeParse({}).success).toBe(false);
      return { data: schema.parse({
        shot_1_line_1: { actionDuringSpeech: "The father tightens his grip on the phone." },
      }) };
    }
    expect(input).toMatchObject({
      audioOnlySubjects: [{ subject: 2, name: "Fern" }],
      shots: [{ cast: [1], dialogue: [{ lineNumber: 1, subject: 2, audioSource: "phone" }, { lineNumber: 2, subject: 1 }] }],
    });
    const output = {
      overview: "A call.", blocking: "The father holds the phone.", soundAndEditing: "Quiet room tone.",
      references: [{ subject: 1, description: "Father" }],
      shots: [{ order: 1, direction: "The father listens.", environmentalActivity: "The engine hums steadily.", sound: "The engine idles under the call.",
        spokenDelivery: [{ lineNumber: 8, language: "Thai", actionDuringSpeech: "He waves." }, { lineNumber: 2, language: "Thai" }] }],
    };
    expect(schema.safeParse({ ...output, shots: [{ ...output.shots[0], sound: "" }] }).error?.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ["shots", 0, "sound"] }),
    ]));
    return { data: schema.parse(output) };
  });

  await runShortDramaPrompt({
    _id: sceneId, projectId, episodeId, characterIds: [callerId, listenerId], updatedAt: new Date(),
    sceneCode: "EP02-S01", order: 1, estDurationSec: 4, shotsApproved: true, clips: [],
    dramaBeat: { entry: "A call begins", exit: "The father listens", dialoguePurpose: "Ask to choose" },
  });

  const clip: Clip = db.save.mock.calls[0][1].$set.clips[0];
  expect(db.generate).toHaveBeenCalledTimes(2);
  expect(clip.referenceSlots?.map(slot => slot.name)).toEqual(["Father"]);
  expect(clip.speakerCharacterIds).toEqual([String(callerId), String(listenerId)]);
  expect(clip.videoPrompt).toContain("<Subject 2>: Offscreen voice only.");
  expect(clip.videoPrompt).toContain("<Audio 1>: <Subject 2> (S1), voice reference.");
  expect(clip.videoPrompt).toContain("<Subject 2> (S1) through the phone speaker: <d>[Thai] หนูขอเลือกเอง</d>");
  expect(clip.videoPrompt).toContain("Keep tight on the receiving phone for the incoming line. Everyone in frame listens with their lips still until the line ends.");
  expect(clip.videoPrompt).toContain("As the incoming line ends, bring <Subject 1> into clear view for the reply from the same camera side.");
  expect(clip.videoPrompt).toContain("During the line, The father tightens his grip on the phone.");
  expect(clip.videoPrompt).not.toContain("He waves.");
  expect(clip.videoPrompt).toContain("<Subject 1> (S2): <d>[Thai] พ่อเข้าใจ</d>");
  expect(clip.videoPrompt).toContain("Sound: The engine idles under the call.");
  expect(videoPromptStructure(clip.videoPrompt)).not.toBe(videoPromptStructure(
    clip.videoPrompt.replace(" through the phone speaker:", ":"),
  ));
});

it("carries the caller's separate location and direct voice into the video prompt", async () => {
  const [sceneId, projectId, episodeId, callerId, receivingLocation, callerLocation] =
    Array.from({ length: 6 }, () => new Types.ObjectId());
  db.characters.mockReturnValue({ lean: async () => [{ _id: callerId, name: "Fern" }] });
  db.locations.mockReturnValue({ lean: async () => [
    { _id: receivingLocation, name: "Shop" }, { _id: callerLocation, name: "House" },
  ] });
  db.shots.mockReturnValue({ sort: () => ({ lean: async () => [{
    _id: new Types.ObjectId(), order: 1, durationSec: 4, direction: {}, locationId: callerLocation,
    characterIds: [callerId], dialogue: [{ speakerId: callerId, lineTh: "หนูขอเลือกเอง", reviewed: true }],
  }] }) });
  db.scenes.mockReturnValue({ select: () => ({ lean: async () => [] }) });
  db.neighbor.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => null }) }) });
  db.project.mockReturnValue({ select: () => ({ lean: async () => null }) });
  db.save.mockResolvedValue({ matchedCount: 1 });
  db.generate.mockImplementation(async ({ schema, user }) => {
    const input = JSON.parse(user);
    expect(input.audioOnlySubjects).toEqual([]);
    expect(input.shots[0]).toMatchObject({ locationSubject: 3, dialogue: [{ subject: 1 }] });
    return { data: schema.parse({
      overview: "Fern speaks from the house.",
      references: ["Fern", "Shop", "House"].map((description, i) => ({ subject: i + 1, description })),
      shots: [{ order: 1, direction: "<Subject 1> speaks into her phone.", environmentalActivity: "Quiet room ambience continues.", spokenDelivery: [{ lineNumber: 1, language: "Thai" }] }],
    }) };
  });
  const result = await runShortDramaPrompt({
    _id: sceneId, projectId, episodeId, locationId: receivingLocation, characterIds: [callerId], updatedAt: new Date(),
    sceneCode: "EP02-S01", order: 1, estDurationSec: 4, shotsApproved: true, clips: [], dramaBeat: {},
  });
  expect(result.clips[0].prompt).toContain("Setting: <Subject 3>.");
  expect(result.clips[0].prompt).toContain("<Subject 1> (S1): <d>[Thai] หนูขอเลือกเอง</d>");
});

it.each([
  { camera: "จากกึ่งกลางด้านหน้ารถ มองตรงผ่านกระจกบังลม", view: "front", placement: "the driver and steering wheel are together on screen left" },
  { camera: "จากฝั่งเบาะผู้โดยสารหน้า เฉียงเข้าหานนท์", view: "driver-side-far", placement: "The driver and steering wheel sit together across that line, on the far side" },
])("writes right-hand-drive placement from the approved $view camera view", async ({ camera, view, placement }) => {
  const [sceneId, projectId, episodeId, locationId] = Array.from({ length: 4 }, () => new Types.ObjectId());
  db.characters.mockReturnValue({ lean: async () => [] });
  db.locations.mockReturnValue({ lean: async () => [{ _id: locationId, name: "ภายในรถของนนท์" }] });
  db.scenes.mockReturnValue({ select: () => ({ lean: async () => [] }) });
  db.neighbor.mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => null }) }) });
  db.project.mockReturnValue({ select: () => ({ lean: async () => null }) });
  db.save.mockResolvedValue({ matchedCount: 1 });
  db.shots.mockReturnValue({ sort: () => ({ lean: async () => [{
    _id: new Types.ObjectId(), order: 1, durationSec: 4, characterIds: [], dialogue: [], camera,
    direction: { blocking: "คนขับนั่งขวาจอ", cut: "ตัดตรงจากภาพมุมสูงของแผนที่เข้าหาคนขับ ตัดออกเมื่อรถจอด" },
  }] }) });
  db.generate.mockImplementation(async ({ schema, user }) => {
    expect(JSON.parse(user).shots[0]).toMatchObject({
      vehicleCabinView: view, vehicleCabinReferenceSubject: 1, direction: { cut: "ตัดออกเมื่อรถจอด" },
    });
    const shot = { order: 1, direction: "The driver sits behind the wheel.", environmentalActivity: "The engine idles quietly.", startBlocking: "The driver is seated at the steering wheel.", cut: "Cut once the vehicle stops.", vehicleCabinView: "rear", spokenDelivery: [] };
    const output = { overview: "The van is ready.", references: [{ subject: 1, description: "Car cabin." }], shots: [shot] };
    expect(schema.safeParse({ ...output, shots: [{ ...shot, direction: "The driver sits on screen right." }] }).error?.issues)
      .toContainEqual(expect.objectContaining({ path: ["shots", 0, "direction"] }));
    expect(schema.safeParse({ ...output, shots: [{ ...shot, cut: "Cut directly from the overhead map to the driver." }] }).error?.issues)
      .toContainEqual(expect.objectContaining({ path: ["shots", 0, "cut"] }));
    return { data: schema.parse(output) };
  });
  const result = await runShortDramaPrompt({
    _id: sceneId, projectId, episodeId, locationId, characterIds: [], updatedAt: new Date(), sceneCode: "EP04-S05",
    order: 5, estDurationSec: 4, shotsApproved: true, clips: [], dramaBeat: {},
  });
  expect(result.clips[0].prompt).toContain(placement);
  expect(result.clips[0].prompt).toContain("Use <Subject 1> to match the seating, console and steering wheel layout from this viewpoint.");
});
