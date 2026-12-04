export const OVERVIEW_RANK_SIZE=10;
export const BUBBLE_RETIRE_HEAT=3_000;
export const BUBBLE_TAPER_HEAT=12_000;

// Keep the original colors first, then extend them with the early topic colors.
const TOPIC_COLORS=[
 '#d77d63','#7897ad','#86a58c','#ac98b2','#b0bac0','#73a6b1',
 '#c1a46b','#c28e8e','#a4ac87','#9e9bc1','#d0b877','#8f9aa8',
 '#82b3ae','#c39480','#9aa97f','#9a8fb0','#8ca9be','#d9b2a5',
 '#7ea991','#b39b86','#b599a7','#8f9ebd','#83a39d','#ba9b73'
];

export const overviewTopicColor=index=>TOPIC_COLORS[index%TOPIC_COLORS.length];
