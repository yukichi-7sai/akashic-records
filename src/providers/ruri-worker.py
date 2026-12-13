"""Offline subprocess for a trusted, explicitly configured local Ruri v3 snapshot."""

import contextlib
import json
from pathlib import Path
import sys

model = None
tokenizer = None


def embed(texts):
    global model, tokenizer
    with contextlib.redirect_stdout(sys.stderr):
        import torch
        import torch.nn.functional as F

        if model is None:
            from transformers import AutoModel, AutoTokenizer

            path = Path(sys.argv[1])
            settings = json.loads((path / "1_Pooling" / "config.json").read_text())
            if settings.get("pooling_mode_mean_tokens") is not True or any(
                value is True and key.startswith("pooling_mode_") and key != "pooling_mode_mean_tokens"
                for key, value in settings.items()
            ):
                raise ValueError("Expected the Ruri v3 mean-pooling layout")
            local = {"local_files_only": True, "trust_remote_code": False}
            tokenizer = AutoTokenizer.from_pretrained(path, **local)
            model = AutoModel.from_pretrained(path, use_safetensors=True, **local).eval()
        vectors = []
        limit = min(getattr(model.config, "max_position_embeddings", 8192), 8192)
        for start in range(0, len(texts), 8):
            batch = tokenizer(texts[start:start + 8], return_tensors="pt", padding=True, truncation=False)
            if batch["input_ids"].shape[1] > limit:
                raise ValueError("Embedding input would be truncated")
            with torch.inference_mode():
                hidden = model(**batch).last_hidden_state.float()
                mask = batch["attention_mask"].unsqueeze(-1).to(hidden.dtype)
                vectors.extend(F.normalize((hidden * mask).sum(1) / mask.sum(1).clamp_min(1), dim=1).tolist())
        return vectors


for line in sys.stdin:
    request = json.loads(line)
    try:
        reply = {"id": request["id"], "vectors": embed(request["texts"])}
    except Exception:
        # Do not echo model paths, text or tracebacks into MCP or stdout.
        reply = {"id": request["id"], "error": "Local Ruri inference was unavailable"}
    print(json.dumps(reply, allow_nan=False, separators=(",", ":")), flush=True)
