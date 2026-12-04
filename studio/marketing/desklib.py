import json
import os
from pathlib import Path
import sys

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"


def windows(length, capacity):
    for start in range(0, length, capacity - 128):
        end = min(start + capacity, length)
        yield start, end
        if end == length:
            break


def main():
    import torch
    from transformers import AutoConfig, AutoModel, AutoTokenizer, PreTrainedModel

    class Desklib(PreTrainedModel):
        config_class = AutoConfig

        def __init__(self, config):
            super().__init__(config)
            self.model = AutoModel.from_config(config)
            self.classifier = torch.nn.Linear(config.hidden_size, 1)
            self.post_init()

        def forward(self, input_ids, attention_mask):
            hidden = self.model(input_ids=input_ids, attention_mask=attention_mask)[0]
            mask = attention_mask.unsqueeze(-1).float()
            pooled = (hidden * mask).sum(dim=1) / mask.sum(dim=1).clamp_min(1e-9)
            return self.classifier(pooled)

    task = json.load(sys.stdin)
    directory = Path(task["model"]).resolve(strict=True)
    tokenizer = AutoTokenizer.from_pretrained(directory, local_files_only=True)
    model = Desklib.from_pretrained(directory, local_files_only=True, use_safetensors=True)
    model.eval()
    tokens = tokenizer(task["text"], add_special_tokens=False, truncation=False)["input_ids"]
    capacity = 768 - tokenizer.num_special_tokens_to_add(pair=False)
    results = []
    with torch.inference_mode():
        for start, end in windows(len(tokens), capacity):
            encoded = tokenizer.prepare_for_model(tokens[start:end], return_tensors="pt")
            input_ids = encoded["input_ids"]
            attention_mask = encoded["attention_mask"]
            if input_ids.ndim == 1:
                input_ids = input_ids.unsqueeze(0)
            if attention_mask.ndim == 1:
                attention_mask = attention_mask.unsqueeze(0)
            logits = model(input_ids, attention_mask)
            results.append({
                "start": start, "end": end, "tokens": input_ids.shape[-1],
                "score": torch.sigmoid(logits).item(),
            })
    json.dump(results, sys.stdout)


if __name__ == "__main__":
    main()
