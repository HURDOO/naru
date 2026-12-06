/**
 * Agent names (AP-D070): `project-word`, where the word comes from this list and no two agents that
 * are not cleaned up share one, so the word alone names an agent for the person and for other agents.
 * A cleaned-up agent's word goes back to the list.
 *
 * The words are short, easy to say and not easily confused with each other or with Naru's own terms
 * (roles, commands, tools).
 */
export const AGENT_NAME_WORDS: readonly string[] = [
  // Trees and plants
  "maple",
  "cedar",
  "birch",
  "willow",
  "aspen",
  "hazel",
  "juniper",
  "pine",
  "elm",
  "fern",
  "moss",
  "clover",
  "ivy",
  "lotus",
  "iris",
  "tulip",
  "daisy",
  "poppy",
  "sage",
  "mint",
  "basil",
  "thyme",
  "ginger",
  "olive",
  "bamboo",
  "cactus",
  "lilac",
  "laurel",
  "magnolia",
  "orchid",
  // Fruit and nuts
  "plum",
  "peach",
  "pear",
  "cherry",
  "lemon",
  "lime",
  "mango",
  "melon",
  "berry",
  "grape",
  "fig",
  "kiwi",
  "almond",
  "walnut",
  "acorn",
  "honey",
  "cocoa",
  "apricot",
  "papaya",
  "pumpkin",
  // Stones
  "pebble",
  "slate",
  "marble",
  "amber",
  "coral",
  "pearl",
  "jade",
  "ruby",
  "opal",
  "onyx",
  "quartz",
  "topaz",
  "garnet",
  "flint",
  // Sky and weather
  "comet",
  "meteor",
  "orbit",
  "nova",
  "aurora",
  "rainbow",
  "dawn",
  "dusk",
  "ember",
  "cloud",
  "mist",
  "frost",
  "breeze",
  "thunder",
  "glacier",
  // Animals
  "otter",
  "beaver",
  "badger",
  "falcon",
  "heron",
  "robin",
  "sparrow",
  "finch",
  "wren",
  "raven",
  "owl",
  "hawk",
  "eagle",
  "swan",
  "crane",
  "pelican",
  "puffin",
  "penguin",
  "panda",
  "koala",
  "lynx",
  "fox",
  "wolf",
  "bear",
  "moose",
  "bison",
  "camel",
  "llama",
  "zebra",
  "tiger",
  "whale",
  "dolphin",
  "walrus",
  "salmon",
  "trout",
  "squid",
  "octopus",
  "crab",
  "lobster",
  "turtle",
  "gecko",
  "iguana",
  "frog",
  "newt",
  "moth",
  "beetle",
  "cricket",
  "hedgehog",
  "rabbit",
  // Places
  "river",
  "brook",
  "creek",
  "lake",
  "pond",
  "canyon",
  "mesa",
  "ridge",
  "summit",
  "valley",
  "meadow",
  "prairie",
  "tundra",
  "island",
  "harbor",
  "lagoon",
  "reef",
  "dune",
  "oasis",
  // Things
  "anchor",
  "compass",
  "lantern",
  "kettle",
  "ladder",
  "basket",
  "button",
  "candle",
  "pillow",
  "quilt",
  "ribbon",
  "saddle",
  "shovel",
  "teapot",
  "violin",
  "cello",
  "banjo",
  "drum",
  "flute",
  "harp",
  "piano",
  "trumpet",
  "tuba",
  "rocket",
  "kite",
  "sail",
  "canoe",
  "kayak",
  "wagon",
  "tractor",
  "bicycle",
  "scooter",
  "ferry",
  "castle",
  "tower",
  "bridge",
  "garden",
  "cabin",
];

/**
 * A free word for a new agent. The seed (its id) picks where to start, so names spread over the list
 * and the same agent gets the same word when it is named again with the same words taken. When every
 * word is taken, a number follows the word.
 */
export function pickAgentNameWord(seed: string, taken: ReadonlySet<string>): string {
  const start = hash(seed) % AGENT_NAME_WORDS.length;
  for (let suffix = 1; ; suffix += 1) {
    for (let offset = 0; offset < AGENT_NAME_WORDS.length; offset += 1) {
      const base = AGENT_NAME_WORDS[(start + offset) % AGENT_NAME_WORDS.length]!;
      const word = suffix === 1 ? base : `${base}${suffix}`;
      if (!taken.has(word)) return word;
    }
  }
}

/**
 * The word a person or agent meant (AP-D070): the word itself or the whole name `project-word`,
 * in any case. Project names may contain `-`; the word never does.
 */
export function agentNameWordOf(reference: string): string {
  const trimmed = reference.trim().toLowerCase();
  return trimmed.slice(trimmed.lastIndexOf("-") + 1);
}

function hash(value: string): number {
  let result = 0;
  for (let index = 0; index < value.length; index += 1) {
    result = (result * 31 + value.charCodeAt(index)) >>> 0;
  }
  return result;
}
