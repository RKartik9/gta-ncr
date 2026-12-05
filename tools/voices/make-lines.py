"""
What the street shouts, and what the player says, spoken: every street line below in every street voice, as
public/sounds/lines/<voice>/<kind>-<n>.mp3; the player's lines in his own voice, as public/sounds/lines/player/;
and public/sounds/lines/index.json for the game (src/hud/shouts.ts) to know what there is.

The voices are AI4Bharat's Indic Parler-TTS (https://huggingface.co/ai4bharat/indic-parler-tts, Apache 2.0): a
neural voice told in words how to say each line (angry and shouting, terrified, casual), by one of its Hindi
speakers, so a line comes out with feeling instead of read aloud. Rohit and Aman for the men, Divya and Rani for
the women, and a couple more of each made by a shift in pitch: eight people in all, and the player.

    uv venv --python 3.12 .venv-tts && uv pip install --python .venv-tts/bin/python torch soundfile git+https://github.com/huggingface/parler-tts.git
    .venv-tts/bin/hf auth login     # the model is gated: accept its terms on Hugging Face first
    .venv-tts/bin/python tools/voices/make-lines.py

(parler-tts pins packages that do not build on Python 3.13 or later: hence 3.12.) Needs ffmpeg on the PATH. The
model (~3.5 GB) is downloaded the first time. A few seconds a line on an Apple or CUDA GPU, slower on a processor
alone: a couple of hours for everything. Run it again after changing a line, a voice or the shaping; pass voice ids
(m1, w2, player...) to remake only those. A run picks up where the last one stopped (lines already made are kept);
pass --fresh to make everything again from nothing.
"""

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy
import soundfile
import torch
from parler_tts import ParlerTTSForConditionalGeneration
from transformers import AutoTokenizer

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "public" / "sounds" / "lines"
MODEL = "ai4bharat/indic-parler-tts"

# What the street says, in Devanagari, so it is said as Delhi says it.
LINES = {
    # nearly run down by the player's car
    "angry": [
        "अबे साले!", "अंधा है क्या?", "ओए! देख के चला!", "तेरे बाप की सड़क है क्या?", "अबे गधे!", "कमीने!",
        "उल्लू के पट्ठे!", "अबे चूतिये!", "भोसड़ीके!", "हरामखोर!", "पागल है क्या बे?", "गाड़ी चलानी नहीं आती?",
        "तेरी माँ की!", "बहन के टक्के!", "लाइसेंस कहाँ से मिला बे?", "अबे ओ हीरो!", "मारेगा क्या?",
        "धीरे चला ना भाई!", "रेस लगी है क्या?", "जान लेगा क्या किसी की?", "रुक, अभी बताता हूँ तुझे!",
        "नंबर नोट कर लिया है मैंने!", "बाप का राज है क्या?", "ओए, ब्रेक नहीं है क्या?",
    ],
    # running from gunfire
    "panic": [
        "भागो!", "बचाओ!", "गोली चल रही है!", "हे भगवान!", "पुलिस को बुलाओ!", "अरे बाप रे!", "मार देगा!",
        "भागो भाई, भागो!", "मम्मी!", "ये पागल है!", "हटो, हटो!", "नीचे झुको!", "कोई बचाओ!", "जल्दी भागो!",
        "अंदर चलो, अंदर!", "हे राम!", "बच्चों को संभालो!", "गोली मत चलाओ!", "भाग, भाग, भाग!", "छुप जाओ!",
    ],
    # watching a fight
    "gawk": [
        "मार साले को!", "अरे छोड़ो उसे!", "ओए होए!", "वीडियो बना, वीडियो!", "पुलिस बुलाओ कोई!", "देख देख देख!",
        "अरे भाई भाई भाई!", "धोएगा आज!", "छोड़ दे यार!", "अरे कोई रोको इन्हें!", "क्या मार रहा है!",
        "गया ये तो!", "ओ तेरी!", "बस कर भाई, मर जाएगा!", "एक और लगा!", "हटो, मुझे भी देखने दो!",
        "ये तो रोज़ का है यहाँ!", "अरे अंकल, बीच में मत आओ!",
    ],
    # squaring up to the player
    "fight": [
        "आजा!", "तेरा बाप कौन है?", "औकात में रह!", "जानता नहीं मैं कौन हूँ?", "चल निकल!", "आज तू गया साले!",
        "हाथ कैसे उठाया?", "तुझे तो मैं!", "बहुत चर्बी है तुझमें!", "रुक तू!", "आ, दो-दो हाथ हो जाएँ!",
        "मुँह तोड़ दूँगा!", "बड़ा आया!", "हिम्मत है तो आ!", "आज तेरी खैर नहीं!", "चल, बाहर निकल!",
        "मेरे इलाके में आके?", "तेरी हड्डियाँ तोड़ दूँगा!",
    ],
    # walked into by the player
    "bump": [
        "अबे! धक्का क्यों मारा?", "देख के नहीं चल सकता?", "ओए! अंधा है क्या?", "साले, आँखें नहीं हैं?",
        "हट बे!", "तमीज़ नहीं है क्या?", "अबे चूतिये, देख के!", "भाई, ज़रा देख के चलो!", "क्या बदतमीज़ी है!",
        "तेरी तो!", "अरे, संभल के!", "पैर पे चढ़ेगा क्या?", "सॉरी तो बोल दे कम से कम!", "जगह नहीं दिख रही?",
        "आराम से भाई!", "उफ़्फ़, ये लोग!",
    ],
    # walked past by the player
    "passby": [
        "क्या देख रहा है?", "भाई साहब, साइड दो!", "ये कौन है बे?", "बड़ा हीरो बन रहा है।", "ओए, सुन!",
        "क्या हाल है भाई?", "नमस्ते जी।", "आज बड़ी गर्मी है यार।", "चाय पीने चलें?", "भैया, मेट्रो किधर है?",
        "अरे वाह, क्या स्टाइल है!", "ज़्यादा मत अकड़!", "आज तो ट्रैफ़िक बहुत है।", "भैया, टाइम क्या हुआ है?",
        "ये पॉल्यूशन मार डालेगा।", "मैच देखा कल?", "ओए होए, क्या बात है!", "हाँ जी, हाँ जी, आ रहा हूँ।",
        "मम्मी का फ़ोन है, रुक।", "दिल्ली की गर्मी, बाप रे!", "कुछ खाने चलें?", "भाई, सिगरेट है?",
    ],
    # a rifle in the player's hands
    "armed": [
        "अरे! इसके पास बंदूक है!", "भाई, बंदूक नीचे कर!", "पुलिस! पुलिस!", "मत मारो भाई!", "भागो, बंदूक है!",
        "अरे बाप रे, बंदूक!", "मुझे कुछ नहीं पता, भाई!", "जाने दो भाई, जाने दो!", "मैंने कुछ नहीं किया!",
        "प्लीज़ मत चलाना!", "ये असली बंदूक है क्या?", "पीछे हटो सब!",
    ],
    # answering the player's greeting
    "greeted": [
        "नमस्ते जी!", "हाँ भाई, बोलो?", "राम राम भाई!", "और भाई, कैसे हो?", "सब बढ़िया, आप सुनाओ?",
        "अरे, नमस्ते नमस्ते!", "हाँ जी?", "जी, नमस्कार।", "क्या हाल है भाई?", "बस चल रहा है, भाई।",
        "जानते हैं क्या हम एक दूसरे को?", "हैलो, हैलो!", "और भाई, क्या चल रहा है?", "सत श्री अकाल जी!",
        "मस्त, एकदम मस्त!", "हाँ हाँ, ठीक हूँ।",
    ],
    # answering the player's compliment
    "praised": [
        "अरे, थैंक यू भाई!", "हें हें, शुक्रिया!", "आप भी कुछ कम नहीं हो!", "मज़ाक कर रहे हो क्या?",
        "अरे वाह, दिल खुश कर दिया!", "शुक्रिया जी, बहुत-बहुत शुक्रिया!", "बस भाई, ऊपरवाले की दया है।",
        "चल हट, झूठा कहीं का!", "सच में? थैंक यू!", "आज तो दिन बन गया!", "ज़्यादा मक्खन मत लगाओ!",
        "हाँ हाँ, पता है मुझे।", "आप बहुत अच्छे हो।", "अरे, ऐसा कुछ नहीं है।",
    ],
    # answering the player's insult
    "insulted": [
        "क्या बोला तूने?", "ज़ुबान संभाल के!", "दिमाग़ ख़राब है क्या?", "तेरी हिम्मत कैसे हुई?",
        "अपनी शक्ल देखी है?", "पागल है क्या?", "चल निकल यहाँ से!", "तू होगा!", "बदतमीज़!",
        "माँ-बाप ने यही सिखाया है?", "जा जा, अपना काम कर!", "मुँह मत लग मेरे!", "बहुत बोल रहा है तू!",
        "दोबारा बोल के दिखा!", "छी, क्या आदमी है!", "पुलिस बुलाऊँ क्या?",
    ],
    # answering the player asking the way
    "directions": [
        "सीधे जाओ, फिर लेफ़्ट।", "मुझे नहीं पता भाई, मैं भी नया हूँ।", "वो रहा, सामने ही तो है!",
        "आगे से राइट ले लेना।", "मेट्रो से चले जाओ, जल्दी पहुँचोगे।", "दो किलोमीटर होगा, ऑटो कर लो।",
        "गूगल मैप देख लो भाई!", "उधर, उस लाल बत्ती के पास।", "पता नहीं, किसी और से पूछ लो।",
        "इनर सर्कल से घूम के जाना पड़ेगा।", "बस यहीं पीछे वाली गली में।", "बहुत दूर है, कैब ले लो।",
        "सीधे चलते जाओ, आ जाएगा।", "अरे, वो तो उल्टी तरफ़ है!",
    ],
}

# What the player says, in his own voice.
PLAYER_LINES = {
    "greet": [
        "नमस्ते जी!", "और भाई, क्या हाल है?", "राम राम!", "कैसे हो भाई?", "हैलो!", "क्या चल रहा है?",
        "सब बढ़िया?", "और बताओ, क्या हाल चाल?", "नमस्कार!", "ओए, कैसा है?", "हाय, कैसे हो?", "सलाम भाई!",
    ],
    "compliment": [
        "क्या बात है, बड़े स्मार्ट लग रहे हो!", "शर्ट मस्त है भाई!", "आज तो जच रहे हो!",
        "वाह, क्या स्टाइल है!", "आप बहुत अच्छे लग रहे हो।", "जूते कहाँ से लिए? बढ़िया हैं!",
        "एकदम हीरो लग रहे हो!", "आपकी स्माइल बहुत प्यारी है।", "क्या पर्सनैलिटी है भाई!", "बाल तो कमाल के हैं!",
    ],
    "insult": [
        "अबे हट!", "क्या देख रहा है बे?", "शक्ल देखी है अपनी?", "चल निकल!", "बड़ा आया हीरो!",
        "अबे ओ, घूर क्या रहा है?", "तेरे जैसे बहुत देखे हैं!", "जा ना, अपना काम कर!", "क्या बे, डर गया?",
        "ओए, रास्ते से हट!", "बकवास मत कर!", "चल फूट यहाँ से!",
    ],
    "ask": [
        "भैया, मेट्रो स्टेशन किधर है?", "इंडिया गेट कैसे जाऊँ?", "सुनिए, कनॉट प्लेस यहीं है?",
        "भाई, यहाँ आसपास पेट्रोल पंप है?", "चांदनी चौक कितनी दूर है?", "भैया, अच्छा ढाबा कहाँ मिलेगा?",
        "भाई, ये कौन सी जगह है?", "जनपथ किस तरफ़ है?", "पालिका बाज़ार कहाँ है?", "भैया, अस्पताल किधर है?",
    ],
    # after draining a carton of protein lassi (the emote): one line, a few takes of it
    "drink": ["आह्ह! मज़ा आ गया बेटा!", "मज़ा आ गया बेटा!", "उफ़्फ़... मज़ा आ गया बेटा!", "वाह! मज़ा आ गया बेटा!"],
}

# How each kind is said: Indic Parler-TTS takes this in words, with the speaker's name in front.
SAID = {
    "angry": "shouts angrily and aggressively at a fast pace, very loud and expressive, with a lot of anger in the voice.",
    "bump": "shouts angrily and rudely at a fast pace, loud and very expressive, clearly irritated.",
    "fight": "shouts in a loud, threatening, aggressive voice at a fast pace, very expressive.",
    "panic": "screams in a terrified, panicked voice at a very fast pace, very loud and highly expressive, full of fear.",
    "armed": "cries out in a frightened, panicked voice at a fast pace, loud and highly expressive, full of fear.",
    "gawk": "shouts excitedly at a fast pace, loud and very expressive, surprised and thrilled.",
    "passby": "speaks casually in a conversational tone at a moderate pace, natural and expressive.",
    "greeted": "speaks in a warm, friendly and casual tone at a moderate pace, natural and expressive.",
    "praised": "speaks in a pleased, slightly shy and happy tone at a moderate pace, smiling, natural and expressive.",
    "insulted": "speaks in an offended, angry and sharp tone at a fast pace, loud and very expressive.",
    "directions": "speaks in a helpful, casual conversational tone at a moderate pace, natural and expressive.",
    # the player's
    "greet": "speaks in a warm, friendly and confident tone at a moderate pace, natural and expressive.",
    "compliment": "speaks in a charming, playful and confident tone at a moderate pace, natural and expressive.",
    "insult": "speaks in a rude, mocking and aggressive tone at a fast pace, loud and very expressive.",
    "ask": "speaks in a polite, casual and curious tone at a moderate pace, natural and expressive.",
    "drink": "sighs with deep satisfaction after a cold refreshing drink, then speaks in a happy, relaxed, smiling tone at a moderate pace, very natural and expressive.",
}
CLOSE = " The recording is very high quality, close up and clear, with no background noise."

# Each street voice: the speaker, and semitones up or down to make another person of them.
VOICES = [
    ("m1", "Rohit", 0.0), ("m2", "Aman", 0.0), ("m3", "Rohit", -2.5), ("m4", "Aman", 2.0), ("m5", "Rohit", 2.0),
    ("w1", "Divya", 0.0), ("w2", "Rani", 0.0), ("w3", "Divya", 2.0),
]
# The player: Aman a little lower, steadier than anyone in the street.
PLAYER = ("player", "Aman", -1.5)


def main():
    if not shutil.which("ffmpeg"):
        sys.exit("ffmpeg is needed on the PATH")
    fresh = "--fresh" in sys.argv
    only = set(sys.argv[1:]) - {"--fresh"}
    device = "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"
    model = ParlerTTSForConditionalGeneration.from_pretrained(MODEL).to(device)
    tokens = AutoTokenizer.from_pretrained(MODEL)
    words = AutoTokenizer.from_pretrained(model.config.text_encoder._name_or_path)
    rate_hz = model.config.sampling_rate

    def make(vid, speaker, semitones, lines):
        # a voice named on the command line is made again; otherwise lines already made are kept
        if fresh or vid in only:
            shutil.rmtree(OUT / vid, ignore_errors=True)
        (OUT / vid).mkdir(parents=True, exist_ok=True)
        torch.manual_seed(sum(map(ord, vid)))
        for kind, texts in lines.items():
            said = words(f"{speaker} {SAID[kind]}{CLOSE}", return_tensors="pt").to(device)
            for n, text in enumerate(texts, 1):
                if (OUT / vid / f"{kind}-{n}.mp3").exists():
                    continue
                prompt = tokens(text, return_tensors="pt").to(device)
                # now and then it rambles on or says nothing: a short line is a second or two, so try again
                for attempt in range(6):
                    audio = model.generate(
                        input_ids=said.input_ids, attention_mask=said.attention_mask,
                        prompt_input_ids=prompt.input_ids, prompt_attention_mask=prompt.attention_mask,
                    ).cpu().numpy().squeeze()
                    # now and then it comes back with nothing at all: a single number, or none
                    audio = numpy.atleast_1d(audio)
                    seconds = len(audio) / rate_hz
                    if 0.35 < seconds < 0.5 + len(text) * 0.12:
                        break
                    print(f"  {vid} {kind}-{n}: {seconds:.1f} s, again", flush=True)
                if seconds < 0.2:
                    # nothing usable after every try: left out (the game only warns of a missing line) rather than stopping the run
                    print(f"  {vid} {kind}-{n}: skipped", flush=True)
                    continue
                rate = 2 ** (semitones / 12)
                with tempfile.NamedTemporaryFile(suffix=".wav") as tmp:
                    soundfile.write(tmp.name, audio, rate_hz)
                    # up or down in pitch at the same speed; silence trimmed off both ends; levelled loud, as a
                    # voice raised in the street is
                    shape = (
                        f"asetrate={rate_hz}*{rate:.4f},aresample=44100,atempo={1 / rate:.4f},highpass=f=90,"
                        "silenceremove=start_periods=1:start_threshold=-42dB,areverse,"
                        "silenceremove=start_periods=1:start_threshold=-42dB,areverse,"
                        "loudnorm=I=-13:TP=-1:LRA=9"
                    )
                    subprocess.run(
                        ["ffmpeg", "-loglevel", "error", "-y", "-i", tmp.name, "-af", shape, "-ac", "1", "-ar", "44100",
                         "-c:a", "libmp3lame", "-b:a", "64k", str(OUT / vid / f"{kind}-{n}.mp3")],
                        check=True,
                    )
            print(f"{vid} {kind}: {len(texts)} lines", flush=True)

    if fresh and not only:
        shutil.rmtree(OUT, ignore_errors=True)
    # the player first: the fewest lines, and the ones to try out soonest
    if not only or PLAYER[0] in only:
        make(*PLAYER, PLAYER_LINES)
    for vid, speaker, semitones in VOICES:
        if not only or vid in only:
            make(vid, speaker, semitones, LINES)
    index = {
        "voices": [{"id": vid, "woman": vid.startswith("w")} for vid, *_ in VOICES],
        "lines": {kind: len(texts) for kind, texts in LINES.items()},
        "player": {kind: len(texts) for kind, texts in PLAYER_LINES.items()},
    }
    (OUT / "index.json").write_text(json.dumps(index, indent=1) + "\n")


if __name__ == "__main__":
    main()
