// Site settings. Fill in your Cloudinary details (see SETUP.md). These are public by design:
// an unsigned upload preset is meant to be used from the browser, and its limits are set in Cloudinary.
export const CONFIG = {
  cloudinary: {
    cloudName: 'sywozk2k',
    uploadPreset: 'vemy_videos',
    hls: false, // adaptive streaming uses more of the free monthly credits; turn on if you have room
    fullSizeVideo: false, // true = play the full-size upload (slower on phones); false = a 720p copy
  },
  // Sign-in buttons shown besides email + password (enable the same providers in Firebase Console).
  providers: [{ id: 'google', label: 'Google' }],
  // Google sign-in through this site's own address (fixes "missing initial state" on iPhones).
  // Needs https://<your-site>.web.app/__/auth/handler in the Google OAuth client's redirect URIs (see SETUP.md).
  signInOnThisSite: true,
  live: false, // LIVE needs a server and is switched off on the free plan
  // The verified owner account is always an admin (the Firestore rules check the same address from the signed ID token).
  ownerEmails: ['vir8030@gmail.com'],
  // Copyright agent shown on the Copyright page (Copyright Act 1987, s. 43G: name, address and contact of the agent).
  // Fill in the postal address before launch.
  copyright: { agentName: 'Vemy Copyright Agent', email: 'vir8030@gmail.com', address: '' },
};
