from contextlib import nullcontext
import os
from pathlib import Path
import runpy
import sys
from types import SimpleNamespace


script, scenario = sys.argv[1:]


class Tensor:
    def __init__(self, *shape):
        self.shape = shape
        self.ndim = len(shape)

    def unsqueeze(self, dim):
        assert dim == 0
        return Tensor(1, *self.shape)


class AutoTokenizer:
    @classmethod
    def from_pretrained(cls, directory, *, local_files_only):
        assert local_files_only and directory == Path(__file__).resolve().parent
        assert os.environ["HF_HUB_OFFLINE"] == os.environ["TRANSFORMERS_OFFLINE"] == "1"
        return cls()

    def __call__(self, text, *, add_special_tokens, truncation):
        return {"input_ids": text.split()}

    def num_special_tokens_to_add(self, *, pair):
        return 2

    def prepare_for_model(self, tokens, *, return_tensors):
        assert return_tensors == "pt"
        length = len(tokens) + 2
        shape = (length,) if scenario == "unbatched tensors" else (1, length)
        return {"input_ids": Tensor(*shape), "attention_mask": Tensor(*shape)}


class AutoConfig:
    pass


class PreTrainedModel:
    config_class = None

    @classmethod
    def from_pretrained(cls, directory, *, local_files_only, use_safetensors):
        assert local_files_only and use_safetensors
        assert directory == Path(__file__).resolve().parent
        if scenario == "offline model loading":
            assert cls.config_class is AutoConfig, "The model loader needs AutoConfig"
        return cls.__new__(cls)

    def eval(self):
        pass

    def __call__(self, input_ids, attention_mask):
        assert input_ids.shape == attention_mask.shape == (1, 5), "Expected [batch, sequence] inputs"
        return SimpleNamespace(item=lambda: 0.75)


sys.modules["torch"] = SimpleNamespace(inference_mode=nullcontext, sigmoid=lambda logits: logits)
sys.modules["transformers"] = SimpleNamespace(
    AutoConfig=AutoConfig, AutoModel=None, AutoTokenizer=AutoTokenizer, PreTrainedModel=PreTrainedModel
)
runpy.run_path(script, run_name="__main__")
