# Reference Papers (Related Work, last 2 years)

Candidate papers for the literature review / related work section. All verified via live search, dated 2024-2026.

## Graph-based alert correlation

- **GraphWeaver: Billion-Scale Cybersecurity Incident Correlation**
  arXiv:2406.01842, June 2024
  https://arxiv.org/pdf/2406.01842
  Relevant to: the graph correlation stage (NetworkX incident clustering). Closest existing work to this part of the pipeline, worth reading in full and directly comparing against.

- **A Graph-Based Approach to Alert Contextualisation in Security Operations Centres**
  arXiv:2509.12923, September 2025
  https://arxiv.org/pdf/2509.12923
  Relevant to: grouping alerts into graph-based clusters and matching them against historical incidents.

- **AI-Driven Security Alert Screening and Alert Fatigue Mitigation in Security Operations Centers: A Survey**
  arXiv:2605.08316, 2026
  https://arxiv.org/pdf/2605.08316
  Relevant to: justifying the alert-volume-reduction claim (the 89 percent figure) against the wider literature on alert fatigue.

## Ephemeral / cloud-native / Kubernetes security

- **FedMon: Federated eBPF Monitoring for Distributed Anomaly Detection in Multi-Cluster Cloud Environments**
  arXiv:2510.10126, October 2025
  https://arxiv.org/pdf/2510.10126
  Relevant to: motivating the gap this project targets, existing runtime monitoring approaches for short-lived, distributed cloud workloads.

- **KubeGuard: LLM-Assisted Kubernetes Hardening via Configuration Files and Runtime Logs Analysis**
  arXiv:2509.04191, September 2025
  https://arxiv.org/pdf/2509.04191
  Relevant to: comparison point, another system combining Kubernetes runtime logs with LLM-based analysis, though for hardening rather than incident triage.

## LLM-based security triage

- **Large Language Models for Security Operations Centers: A Comprehensive Survey**
  arXiv:2509.10858, September 2025
  https://arxiv.org/abs/2509.10858
  Relevant to: positioning the LLM triage stage within the broader SOC-LLM literature.

- **Information-Dense Reasoning for Efficient and Auditable Security Alert Triage (COMET)**
  arXiv:2512.08169, December 2025
  https://arxiv.org/pdf/2512.08169
  Relevant to: closest existing work to the LLM triage stage. COMET is deployed in production (Microsoft cloud services) as an LLM-based incident triage system, strong direct comparison.

- **Integrating Large Language Models into Security Incident Response**
  Kramer et al., USENIX SOUPS 2025
  https://www.usenix.org/system/files/soups2025-kramer.pdf
  Relevant to: honest limitations of LLM-based triage (reported omission/inaccuracy rates), useful for the discussion/limitations section, and as justification for this project's cached + templated fallback design.

---

## Note on older foundational citations

The algorithms actually implemented in this pipeline (Isolation Forest, ECOD, PyOD, isotonic calibration, MITRE ATT&CK) predate the 2-year window and are intentionally left out of this list since they are method citations, not related work. They still belong in the paper's Methods section as the standard citation for the technique being used, separate from this related-work list.
