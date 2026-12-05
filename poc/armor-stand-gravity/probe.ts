import { system, world, type Entity, type VanillaEntityIdentifier } from "@minecraft/server";

// Issue #513: does an armor_stand definition override let an existing stand switch gravity off and on?
const delays = [0, 1, 2, 3, 5, 10, 20, 40];
const d = () => world.getDimension("overworld");
const out = (kind: string, value: unknown) => console.log(`GRAVITY_${kind} ` + JSON.stringify(value));
const byTag = (tag: string) => d().getEntities({tags: [tag], type: "minecraft:armor_stand"})[0];
const count = (selector: string) => d().runCommand(`testfor ${selector}`).successCount;
const state = (e: Entity) => ({
  family: count(`@e[tag=${e.getTags()[0]},family=je2be_gravity_probe]`),
  helmet: count(`@e[tag=${e.getTags()[0]},hasitem={item=iron_helmet,location=slot.armor.head}]`),
  health: e.getComponent("minecraft:health")?.currentValue,
  nameTag: e.nameTag,
  components: e.getComponents().map(c => c.typeId).sort(),
});

async function track(phase: string, names: string[]) {
  const start = system.currentTick;
  for (let delay = 0; delay <= 40; delay++) {
    if (delay) await system.waitTicks(1);
    if (!delays.includes(delay)) continue;
    for (const name of names) {
      const e = byTag(name);
      out("ROW", {phase, name, delay: system.currentTick - start, y: e?.location.y ?? null});
    }
  }
}

async function before() {
  d().runCommand("fill 0 89 0 31 89 31 stone");
  const spawn = (tag: string, x: number) => {
    const e = d().spawnEntity("minecraft:armor_stand" as VanillaEntityIdentifier, {x, y: 90, z: 4.5});
    e.addTag(tag);
    return e;
  };
  const control = spawn("g_control", 4.5);
  const subject = spawn("g_subject", 10.5);
  const falling = spawn("g_falling", 16.5);
  const cleared = spawn("g_cleared", 28.5);
  subject.nameTag = "subject";
  subject.runCommand("replaceitem entity @s slot.armor.head 0 iron_helmet");
  d().runCommand("summon armor_stand 22.5 100 4.5 0 0 je2be:no_gravity_add g_summoned");
  d().getEntities({name: "g_summoned"})[0]?.addTag("g_summoned");
  await system.waitTicks(5);
  out("STATE", {phase: "settled", subject: state(subject), control: state(control)});

  // Route order of the representative map: change gravity, then teleport into the air.
  subject.triggerEvent("je2be:no_gravity_add");
  subject.teleport({x: 10.5, y: 100, z: 4.5});
  control.teleport({x: 4.5, y: 100, z: 4.5});
  falling.teleport({x: 16.5, y: 110, z: 4.5});
  cleared.teleport({x: 28.5, y: 110, z: 4.5});
  await system.waitTicks(3);
  falling.triggerEvent("je2be:no_gravity_add");
  cleared.triggerEvent("je2be:no_gravity_add");
  out("VELOCITY", {before: cleared.getVelocity()});
  cleared.clearVelocity();
  await track("disabled", ["g_control", "g_subject", "g_falling", "g_cleared", "g_summoned"]);
  out("STATE", {phase: "disabled", subject: state(subject), control: state(control)});

  subject.triggerEvent("je2be:no_gravity_remove");
  await track("enabled", ["g_subject"]);
  out("STATE", {phase: "enabled", subject: state(subject)});

  subject.triggerEvent("je2be:no_gravity_add");
  subject.teleport({x: 10.5, y: 100, z: 4.5});
  await system.waitTicks(5);
  out("STATE", {phase: "saved", subject: state(subject), y: subject.location.y});
  out("DONE", {phase: "before"});
}

async function after() {
  await track("restarted", ["g_subject", "g_summoned"]);
  const subject = byTag("g_subject");
  if (!subject) throw Error("subject is missing after restart");
  out("STATE", {phase: "restarted", subject: state(subject)});
  subject.triggerEvent("je2be:no_gravity_remove");
  await track("restarted_enabled", ["g_subject"]);
  out("DONE", {phase: "after"});
}

system.afterEvents.scriptEventReceive.subscribe(ev => {
  if (ev.id !== "probe:gravity") return;
  void (ev.message === "after" ? after() : before()).catch(error => out("ERROR", String(error)));
});
