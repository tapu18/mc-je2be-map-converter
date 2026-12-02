import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { JavaServer } from "@je2be/bridge";
import { readNbt } from "@je2be/core";
import { expect, it } from "vitest";
import { ClickClient } from "./java-client.ts";

const trigger = "click_trigger";
const score = "click_probe";

function offlineProfile(name: string) {
  // UUIDUtil.createOfflinePlayerUUID uses a version 3 UUID with this input.
  const bytes = createHash("md5").update("OfflinePlayer:" + name).digest();
  bytes[6] = (bytes[6]! & 15) | 48;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString("hex");
  const uuid = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  return { uuid, name };
}

function clickCommand(message: Buffer) {
  // Java's network NBT omits the root name. Add an empty name and drop the overlay flag.
  if (message[0] !== 10) return undefined;
  const tag = readNbt(Buffer.concat([message.subarray(0, 1), Buffer.alloc(2), message.subarray(1, -1)]), "java").tag;
  const click = tag.type === "compound" ? tag.value.get("click_event") : undefined;
  if (click?.type !== "compound") return undefined;
  const action = click.value.get("action");
  const command = click.value.get("command");
  if (action?.value === "run_command" && command?.type === "string") return command.value;
}

it("runs the tellraw command as an offline Java client with and without OP", async () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-tellraw-"));
  try {
    writeFileSync(join(dir, "pack.mcmeta"), JSON.stringify({
      pack: { description: "#415 click probe", min_format: 121, max_format: 121 },
    }));
    mkdirSync(join(dir, "data/probe/function"), { recursive: true });
    writeFileSync(join(dir, "data/probe/function/click.mcfunction"), [
      `scoreboard players add @s ${score} 10`,
      "setblock ~1 ~ ~ gold_block",
    ].join("\n"));
    const java = await JavaServer.start({ datapacks: [dir], forceload: [0, 0, 15, 15] });
    const whitelist = join(dirname(java.worldDirectory), "whitelist.json");
    const previous = existsSync(whitelist) ? readFileSync(whitelist, "utf8") : undefined;
    const name = "Click" + randomBytes(4).toString("hex");
    try {
      const exec = (command: string) => java.exec(command);
      writeFileSync(whitelist, JSON.stringify([...JSON.parse(previous ?? "[]"), offlineProfile(name)]));
      expect(await exec("whitelist reload")).toContain("Reloaded");
      await exec("whitelist on");
      await exec("fill 5 79 5 12 79 12 stone");
      await exec(`scoreboard objectives add ${score} dummy`);
      await exec(`scoreboard objectives add ${trigger} trigger`);
      const client = ClickClient.connect(name);
      try {
        await expect.poll(() => {
          if (client.error) throw client.error;
          return exec(`execute if entity @a[name=${name}]`);
        }, { timeout: 15_000 }).toContain("Test passed");
        await exec(`tp ${name} 8.5 80 8.5`);

        const click = async (command: string, reply: string) => {
          const from = client.messages.length;
          const component = { text: "Click probe", click_event: { action: "run_command", command: "/" + command } };
          await exec(`tellraw ${name} ${JSON.stringify(component)}`);
          const received = () => client.messages.slice(from).map(clickCommand).find(Boolean);
          await expect.poll(received).toBe("/" + command);
          client.command(received()!.slice(1));
          await expect.poll(() => {
            if (client.error) throw client.error;
            return client.messages.slice(from).map(message => message.toString("utf8"));
          }).toEqual(expect.arrayContaining([expect.stringContaining(reply)]));
        };

        for (const op of [false, true]) {
          if (op) expect(await exec(`op @a[name=${name}]`)).toContain("server operator");
          await exec(`scoreboard players set ${name} ${score} 0`);
          await exec(`scoreboard players set ${name} ${trigger} 0`);
          await exec(`scoreboard players enable ${name} ${trigger}`);
          await exec("setblock 9 80 8 air");
          await click(`trigger ${trigger} add 3`, "commands.trigger.add.success");
          await click(`trigger ${trigger} add 3`, "commands.trigger.failed.unprimed");
          expect(await exec(`scoreboard players get ${name} ${trigger}`)).toContain("has 3");
          await click("setblock ~1 ~ ~ diamond_block", op ? "commands.setblock.success" : "command.unknown.command");
          expect(await exec(`execute if block 9 80 8 ${op ? "diamond_block" : "air"}`)).toContain("Test passed");
          await click("execute as @s at @s run setblock ~1 ~ ~ emerald_block",
            op ? "commands.setblock.success" : "command.unknown.command");
          expect(await exec(`execute if block 9 80 8 ${op ? "emerald_block" : "air"}`)).toContain("Test passed");
          await click("function probe:click", op ? "commands.function.scheduled.single" : "command.unknown.command");
          expect(await exec(`scoreboard players get ${name} ${score}`)).toContain(`has ${op ? 10 : 0}`);
          expect(await exec(`execute if block 9 80 8 ${op ? "gold_block" : "air"}`)).toContain("Test passed");
        }
      } finally {
        try {
          await exec(`deop @a[name=${name}]`);
        } finally {
          client.close();
        }
      }
    } finally {
      try {
        if (previous === undefined) rmSync(whitelist, { force: true });
        else writeFileSync(whitelist, previous);
      } finally {
        await java.stop();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
