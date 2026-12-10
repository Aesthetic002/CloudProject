# Sentinel on Kubernetes (Minikube / Kind / Docker Desktop)

This directory contains production-aligned manifests and container definitions to deploy **Sentinel** inside a Kubernetes cluster and ingest real `audit.k8s.io/v1` logs.

## Contents
- `Dockerfile.backend` / `Dockerfile.frontend` + `nginx.conf`: Container images for FastAPI (`sentinel-api`) and React UI (`sentinel-ui`).
- `namespace.yaml` & `rbac.yaml`: `sentinel-security` namespace and least-privilege ServiceAccount (`sentinel-remediator`) for pod quarantine & RBAC cleanup.
- `audit-webhook.yaml`: kube-apiserver audit **webhook** backend config — streams `EventList` batches to `POST /api/live/k8s-audit`, which feeds the Live Monitor (`/app/live`). See [docs/live_data.md](../../docs/live_data.md).
- `audit-policy.yaml`: API server audit policy capturing full `RequestResponse` payloads for ephemeral pods, services, and RBAC changes.
- `networkpolicy-quarantine.yaml`: Zero-egress/ingress isolation policy template used by one-click remediation.
- `deployment.yaml`: Cluster Deployments and NodePort Service (`http://<node-ip>:30517/app`).
- `demo-workloads.yaml`: Side-by-side benign `CronJob` vs. bare ephemeral `Pod` for live demonstrations.

## Quick Deploy on Minikube or Kind

```bash
# 1. Build images (inside Minikube Docker daemon if using minikube)
# eval $(minikube docker-env)
docker build -f deploy/k8s/Dockerfile.backend -t sentinel-api:latest .
docker build -f deploy/k8s/Dockerfile.frontend -t sentinel-ui:latest .

# 2. Apply namespace, RBAC, and deployments
kubectl apply -f deploy/k8s/namespace.yaml
kubectl apply -f deploy/k8s/rbac.yaml
kubectl apply -f deploy/k8s/deployment.yaml

# 3. Access the SOC console
minikube service sentinel-ui -n sentinel-security
```
