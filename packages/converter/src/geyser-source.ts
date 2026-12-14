// #14 で承認した対応表だけを取得する。版とチェックサムは同時に更新すること。
export const GEYSER_SOURCE = {
  repository: "https://github.com/GeyserMC/mappings",
  revision: "03224e6f18805cfccff3bea37770320cb62193d2",
  javaVersion: "26.3",
  bedrockVersion: "1.26.70",
  sha256: {
    "blocks.nbt": "a62af58974b4058f405fc42d5dbdd1645e60408cf52dd7a7cef508bb05d3250e",
    "items.json": "89ec17a95b005e5dac170d7834a18da79952c914e8f29201f6fe9a1cdb992179",
    "sounds.json": "40caea9b5dfe121eebdd8758a78c95d7b0cf9b7df90d622f192579fac9e30432",
    "particles.json": "3ac0ead88d6cf42f00da739ba8da228660ef3f2044ec3a2e8d53a80161428df8",
    "LICENSE": "4f49de5134b13de98672e8f870aae5d36f5b415086fb1c6fdf832b78c47c7094",
    "java-blocks.json": "7a0de8aaf7b04d00c40b8ffdc4cfe75184cff2e821d336a020573201867105a4",
  },
} as const;
