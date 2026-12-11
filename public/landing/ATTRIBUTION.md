# Landing media and design provenance

Nimbus Grid by Eli. Source package supplied by the user at A:\Desktop\nimbus-grid-1.0.0, metadata version 1.0.0. Package metadata declares CC-BY-4.0 and homepage https://motionsites.ai/sections. License: https://creativecommons.org/licenses/by/4.0/ . Aevlo's adaptation changes typography, colors, copy, layout details, interactions and performance implementation.

Cloud Compute by Xor: https://fragcoord.xyz/s/c6zisyc6 . The supplied Nimbus example references the live embed https://fragcoord.xyz/embed/c6zisyc6?viewport=1422x800 . The poster and desktop/mobile videos are pre-rendered captures of that scene, crossfaded into a local loop. The shader is a separately authored asset; the package license does not establish the shader's license. Its commercial publication rights have not been verified.

clouds-desktop.mp4: H.264, 1280×720, 30 fps, 8.433 seconds, 2,197,947 bytes.
clouds-mobile.mp4: H.264, 640×360, 30 fps, 8.433 seconds, 803,685 bytes.
cloud-poster.webp: still from the same scene, 34,498 bytes.

December 10 loop repair removes the frozen capture start and near-duplicate frames, slows and interpolates motion offline, and bakes a 2.5-second eased crossfade into the cyclic frame sequence. Both videos use one-second keyframe intervals, no B-frames and fast-start MP4 metadata. Generation and continuity measurements are retained under output/playwright/nimbus-optimization. The earlier captured video remains in the standalone prototype's media directory as the generation source; the public landing page uses the repaired assets above.

The original user-provided files remain unchanged. This is a local implementation; no MotionSites purchase or deployment was performed.

The landing runtime downloads each selected clip once, shares its object URL between two video layers, and briefly fades a prepared incoming layer above the opaque outgoing layer. The hidden outgoing layer then pauses and resets. This hides native end-of-file seek gaps without a live shader; both layers pause offscreen and unload under reduced-motion/data preferences.
