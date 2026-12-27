// Moods and occasions for music in the sound library (Free music). A track can have up to 3.
export const MOODS = [
  ['happy', 'Happy', '😊'], ['chill', 'Chill', '😌'], ['sad', 'Sad', '😢'], ['epic', 'Epic', '⚡'], ['romantic', 'Romantic', '💞'],
  ['energetic', 'Energetic', '🔥'], ['funny', 'Funny', '🤪'], ['calm', 'Calm', '🌿'], ['inspiring', 'Inspiring', '🌅'], ['dramatic', 'Dramatic', '🎭'],
  ['mysterious', 'Mysterious', '🕵️'], ['scary', 'Scary', '👻'], ['dreamy', 'Dreamy', '☁️'], ['cute', 'Cute', '🐣'], ['groovy', 'Groovy', '🕺'],
  ['party', 'Party', '🎉'], ['sport', 'Sport', '⚽'], ['travel', 'Travel', '✈️'], ['cinematic', 'Cinematic', '🎬'], ['lofi', 'Lo-fi', '🎧'],
  ['acoustic', 'Acoustic', '🎸'], ['piano', 'Piano', '🎹'], ['classical', 'Classical', '🎻'], ['jazz', 'Jazz', '🎷'], ['rock', 'Rock', '🤘'],
  ['electronic', 'Electronic', '🎛️'], ['hiphop', 'Hip-hop', '🎤'], ['retro', 'Retro', '📼'], ['traditional', 'Traditional', '🪘'], ['nature', 'Nature', '🌧️'],
  ['kids', 'Kids', '🧸'], ['birthday', 'Birthday', '🎂'], ['wedding', 'Wedding', '💍'], ['raya', 'Raya', '🌙'], ['ramadan', 'Ramadan', '🕌'],
  ['merdeka', 'Merdeka', '🇲🇾'], ['cny', 'Chinese New Year', '🧧'], ['deepavali', 'Deepavali', '🪔'], ['christmas', 'Christmas', '🎄'], ['holiday', 'Holiday', '🏖️'],
].map(([id, name, emoji]) => ({ id, name, emoji }));
export const MOOD_IDS = MOODS.map((m) => m.id);
export const cleanMoods = (list) => [...new Set((Array.isArray(list) ? list : []).map(String).filter((m) => MOOD_IDS.includes(m)))].slice(0, 3);
