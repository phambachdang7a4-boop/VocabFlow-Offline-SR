export const DICTIONARY_REVIEWED_CORRECTIONS_REVISION = "audit-session-001-v1";

export const DICTIONARY_REVIEWED_CORRECTIONS = [
  {
    term: "'tween",
    wordId: 219283,
    wordDefinitionId: 427421,
    originalDefinition: ".",
    originalPos: "E",
    originalSubPos: null,
    originalExample: "The old form 'tween appears in poetry.",
    correctedDefinition:
      "Dạng tỉnh lược của “between”; chỉ vị trí ở giữa.",
    correctedExample: "The cottage stood 'tween two hills.",
    sourceUrl: "https://github.com/globalwordnet/english-wordnet",
    sourceNote:
      "Open English WordNet gloss identifies the headword as a form of “between”.",
  },
  {
    term: "'twixt",
    wordId: 219284,
    wordDefinitionId: 427422,
    originalDefinition: ".",
    originalPos: "E",
    originalSubPos: null,
    originalExample: "The old form 'twixt appears in poetry.",
    correctedDefinition:
      "Dạng cổ của “betwixt”; chỉ vị trí ở giữa hoặc trong khoảng giữa.",
    correctedExample: "A narrow path ran 'twixt the river and the road.",
    sourceUrl: "https://github.com/globalwordnet/english-wordnet",
    sourceNote:
      "Open English WordNet gloss identifies the headword as “betwixt”; the pinned dictionary maps “betwixt” to “ở khoảng giữa”.",
  },
] as const;
