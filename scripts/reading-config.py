import json, pathlib, tomllib
root = pathlib.Path(__file__).resolve().parents[1]
cfg = tomllib.loads((root/"reading.toml").read_text())
for key in ["free","member","reward","minimum","membershipDays","grantMinutes"]:
    if type(cfg[key]) is not int or not 0 < cfg[key] <= 365:
        raise ValueError(key)
if cfg["member"] < cfg["free"]:
    raise ValueError("member")
(root/"shared/reading.json").write_text(json.dumps(cfg,ensure_ascii=False,indent=2)+"\n")
