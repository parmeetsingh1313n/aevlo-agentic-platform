"""Offline sentence embeddings for the local multilingual index."""

import re
from functools import lru_cache
from pathlib import Path
from threading import Lock

from fastapi import HTTPException

from .embeddings import EmbedRequest
from .guardrails import policy

MODEL = "multilingual-minilm-v1"
ROOT = Path(__file__).resolve().parents[1] / ".local" / "minilm-v1"
_lock = Lock()

# Preserve the original wording. Short colloquial queries often omit the
# English domain terms found in a bilingual handbook.
_TERMS = {
    "छुट्टी|छुट्टियों|chutti|chhutti": "employee vacation leave",
    "नियम|niyam": "rules policy",
    "उपस्थिति|हाजिरी|hazri": "attendance",
    "शुल्क|fees": "fee payment",
    "वेतन|tankhwa": "salary",
    "परीक्षा|pariksha": "exam",
    "तारीख|tarikh": "date",
}


def expand(value: str):
    if len(value) > 180:
        return value
    tokens = set(re.findall(r"[\w\u0900-\u097f]+", value.casefold()))
    return " ".join([value, *(v for k, v in _TERMS.items() if tokens.intersection(k.split("|")))])


@lru_cache(maxsize=1)
def load():
    import onnxruntime as ort
    from tokenizers import Tokenizer

    tokenizer = Tokenizer.from_file(str(ROOT / "tokenizer.json"))
    tokenizer.enable_truncation(max_length=128, stride=16)
    tokenizer.enable_padding(pad_id=tokenizer.token_to_id("<pad>"), pad_token="<pad>")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    encoder = ort.InferenceSession(
        str(ROOT / "model_quantized.onnx"), options, providers=["CPUExecutionProvider"]
    )
    return tokenizer, encoder


def vectors(texts):
    import numpy as np

    tokenizer, encoder = load()
    windows = []
    for index, encoded in enumerate(tokenizer.encode_batch([expand(text) for text in texts])):
        windows.extend((index, part) for part in [encoded, *encoded.overflowing])
    sums = np.zeros((len(texts), 384), dtype=np.float32)
    for start in range(0, len(windows), 12):
        batch = windows[start : start + 12]
        ids = np.array([w.ids for _, w in batch], dtype=np.int64)
        mask = np.array([w.attention_mask for _, w in batch], dtype=np.int64)
        fields = {"input_ids": ids, "attention_mask": mask, "token_type_ids": np.zeros_like(ids)}
        output = encoder.run(None, {i.name: fields[i.name] for i in encoder.get_inputs()})[0]
        pooled = (output * mask[:, :, None]).sum(axis=1)
        for (index, _), row in zip(batch, pooled, strict=True):
            sums[index] += row
    norms = np.linalg.norm(sums, axis=1, keepdims=True)
    if not np.all(np.isfinite(norms)) or (norms <= 0).any():
        raise ValueError("Invalid embedding")
    return (sums / norms).tolist()


def local_embed(payload: EmbedRequest):
    if policy(*payload.texts).decision == "block":
        raise HTTPException(422, "Embedding input blocked")
    try:
        with _lock:
            return {"model": MODEL, "vectors": vectors(payload.texts)}
    except Exception:
        raise HTTPException(503, "Local embedding model unavailable") from None
