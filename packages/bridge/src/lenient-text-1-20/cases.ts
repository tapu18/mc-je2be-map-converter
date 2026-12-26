// JSON texts that Java before 1.20.3 may read more leniently than later releases (#1667).

const a = (style: string) => `{"text":"a",${style}}`;

export const lenientTexts: readonly string[] = [
  // What both read alike.
  '"a"', '{"text":"a"}', a('"color":"red"'), a('"color":"#FF0000"'), a('"bold":true'), a('"bold":false'),
  // Colors.
  ...['"nocolor"', '"reset"', '"RED"', '"bold"', '""', '"#fff"', '"#GGGGGG"', '"#"', '"#1234567"', '"#-1"', "5", "true", "null", '["red"]', "{}"].map(value => a(`"color":${value}`)),
  a('"color":"nocolor","bold":true,"extra":[{"text":"b","color":"nocolor"}]'),
  '{"text":"a","color":"red","extra":[{"text":"b","color":"nocolor"},{"text":"c","color":"reset"}]}',
  // Flags.
  ...['"true"', '"TRUE"', '"false"', '"yes"', '""', "1", "0", "1.0", "null", "[true]", '["true"]', "{}"].map(value => a(`"bold":${value}`)),
  a('"italic":"true","underlined":"false","strikethrough":"TRUE","obfuscated":1'),
  // Contents.
  ...["5", "1.50", "1e3", "true", "null", '["b"]', "{}"].map(value => `{"text":${value}}`),
  "5", "1.50", "true", "null", "[]", "{}", '["a"]', '["a",5,true,1.50]', '[["a"],"b"]', "[5]", '["a",null]', '[{"text":"a","bold":"true"},{"text":"b","bold":"false"}]',
  a('"extra":[]'), a('"extra":"b"'), a('"extra":{"text":"b"}'), a('"extra":[5,true]'), a('"extra":[["b","c"]]'), a('"extra":["b",{"text":"c","color":"nocolor"}]'), a('"extra":null'), '{"extra":["a"]}',
  '{"translate":"a","text":"b"}', a('"unknown":1'), '{"type":"text","text":"a"}', '{"type":"nope","text":"a"}', '{"type":"translatable","text":"a","translate":"b"}',
  // Translations.
  '{"translate":5}', '{"translate":"%s","with":[5]}', '{"translate":"%s%s","with":[true,"a"]}', '{"translate":"a","with":[]}', '{"translate":"%s","with":"a"}', '{"translate":"%s","with":[{"text":"a","color":"nocolor"}]}',
  '{"translate":"%s","with":[{"text":"a"}]}', '{"translate":"a","fallback":5}', '{"translate":"a","fallback":"b"}', '{"translate":"a","fallback":null}', '{"translate":"%s","with":[["a","b"]]}', '{"translate":"%s","with":[null]}',
  // Dynamic contents.
  '{"score":{"name":"a","objective":"b"}}', '{"score":{"name":"a","objective":"b","value":"3"}}', '{"score":{"name":5,"objective":6}}', '{"score":{"name":"a"}}', '{"score":"a"}',
  '{"selector":"@s"}', '{"selector":5}', '{"selector":"not a selector"}', '{"selector":"@s","separator":5}', '{"selector":"@s","separator":{"text":"-","color":"nocolor"}}', '{"selector":"@s","separator":null}',
  '{"keybind":"key.jump"}', '{"keybind":5}',
  '{"nbt":"a","storage":"b:c"}', '{"nbt":"a","storage":"b:c","interpret":true}', '{"nbt":"a","storage":"b:c","interpret":"true"}', '{"nbt":"a","storage":"b:c","interpret":1}', '{"nbt":"a","storage":"B C"}', '{"nbt":"a"}',
  '{"nbt":5,"storage":"b:c"}', '{"nbt":"a","entity":"@s"}', '{"nbt":"a","block":"~ ~ ~"}', '{"nbt":"a[","entity":"@s"}', '{"nbt":"a","entity":"@s","storage":"b:c"}', '{"nbt":"a","storage":"b:c","separator":5}',
  // The rest of the style.
  ...["5", "true", "null", '["b"]'].map(value => a(`"insertion":${value}`)),
  ...['"minecraft:uniform"', '"uniform"', '"Not Valid"', "5", "null"].map(value => a(`"font":${value}`)),
  ...[
    '{"action":"run_command","value":"/say a"}', '{"action":"run_command","value":5}', '{"action":"run_command"}', '{"action":"nope","value":"a"}', '{"value":"a"}', '{"action":"open_file","value":"a"}',
    '{"action":"change_page","value":2}', '{"action":5,"value":"a"}', '"a"', "null", '{"action":"run_command","value":null}', '{"action":"RUN_COMMAND","value":"a"}', "{}",
  ].map(value => a(`"clickEvent":${value}`)),
  ...[
    '{"action":"show_text","contents":"b"}', '{"action":"show_text","contents":5}', '{"action":"show_text","contents":{"text":"b","color":"nocolor"}}', '{"action":"show_text","value":"b"}', '{"action":"show_text","value":{"text":"b","bold":"true"}}',
    '{"action":"show_text"}', '{"action":"nope","contents":"b"}', '{"contents":"b"}', '"a"', "null", "{}",
    '{"action":"show_item","contents":"minecraft:stick"}', '{"action":"show_item","contents":{"id":"minecraft:stick"}}', '{"action":"show_item","contents":{"id":"minecraft:stick","count":"2"}}', '{"action":"show_item","contents":{"id":"minecraft:nope"}}',
    '{"action":"show_item","contents":{"id":"minecraft:grass"}}', '{"action":"show_item","contents":{"id":"minecraft:stick","tag":"{a:1b}"}}', '{"action":"show_item","contents":{"id":"minecraft:stick","tag":"{a"}}', '{"action":"show_item","value":"{id:\\"minecraft:stick\\",Count:1b}"}',
    '{"action":"show_entity","contents":{"type":"minecraft:pig","id":"00000001-0000-0002-0000-000300000004"}}', '{"action":"show_entity","contents":{"type":"minecraft:pig","id":"00000001-0000-0002-0000-000300000004","name":{"text":"b","color":"nocolor"}}}',
    '{"action":"show_entity","contents":{"type":"minecraft:pig","id":"nope"}}',
  ].map(value => a(`"hoverEvent":${value}`)),
  // JSON syntax.
  "{'text':'a'}", '{text:"a"}', '{"text":a}', '{"text":"a",}', '["a",]', '{"text":"a"} b', '{"text":"a","color":True}', '{"text":"a","bold":TRUE}', '{"text"="a"}', '{"text":"a";"bold":true}', '{"text":"a","bold":tru}',
];
