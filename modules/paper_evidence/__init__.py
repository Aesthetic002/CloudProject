"""Paper evidence: one module that reproduces every number, table and figure in the IEEE paper.

    python -m modules.paper_evidence.build

reads the pipeline artifacts in data/processed/ (+ the ground-truth sidecar data/raw/labels.jsonl,
used ONLY for evaluation, exactly as in the paper) and writes:

  data/processed/paper_metrics.json                 every metric quoted in the paper
  modules/dashboard/frontend/public/data/paper.json same payload, read by the dashboard's
                                                    "Research Evidence" page
  docs/paper/figures/fig*.pdf|png                   the exact figures embedded in the paper

Because the paper's figures and the dashboard's charts are generated from the same JSON, every
figure in the paper has a live counterpart in the project (and tests/test_paper_consistency.py
asserts the headline numbers quoted in the paper still hold).
"""
