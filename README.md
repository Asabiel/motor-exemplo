# motor-exemplo — Repositório de Produção de um Motor (GitOps Pull-Based)

Exemplo enxuto do que **realmente deve existir** no repositório de um motor individual da **Plataforma Interna de Decisão** em produção (**Azure AKS** ou **AWS EKS**): apenas o contrato, as regras, os cenários de regressão, os `values` por ambiente e a esteira CI/CD — **zero código Java e zero duplicação de infraestrutura**.

- **Motor de exemplo:** `motor-credito-exemplo` (`NATIVE`, `tenantId: default`)
- **Descoberta automática:** o Helm Chart central da plataforma publica o `Service` `<engineKey>-runtime` (`motor-credito-exemplo-runtime:8081`), descoberto automaticamente pelo `decision-gateway` (`GATEWAY_K8S_DNS_ENABLED=true`).

## Separação de responsabilidades (por que este repo é enxuto?)

| Fica **neste repositório** (time dono do motor) | Fica no **repositório da plataforma / cluster** (Platform Engineering) |
| :--- | :--- |
| `engine.yaml` (contrato, PII, políticas) | Helm Chart central `oci://<registry>/charts/decision-engine-runtime` |
| `rules/<engineKey>.json` (ou `.dmn`) | ArgoCD (`Application` / `ApplicationSet`) ou Flux v2 (`GitRepository` / `HelmRelease`) |
| `scenarios/regressao.json` (`US-020`) | Imagem base `engine-runtime` / `kie-engine-runtime` (Java, Spring, CVEs) |
| `deploy/values-{dev,hml,prod}.yaml` | Azure Key Vault CSI / AWS External Secrets Operator + IAM/Workload Identity |
| Esteira CI + webhook GitOps (`US-030`) | `docker-compose` / tooling de ambiente local |

## Fluxo de produção

```mermaid
flowchart LR
    Dev["Time / PR no GitHub"] --> CI["GitHub Actions\n(valida contrato, regras, cenários e guardrails prod)"]
    CI -->|"Merge em main"| CP["Control Plane\nWebhook GitOps HMAC (US-030)\n→ Draft / ChangeRequest"]
    Repo["GitHub Repo\n(Asabiel/motor-exemplo)"] -->|"Pull contínuo"| GitOps["ArgoCD ou Flux v2\n(no AKS / EKS)"]
    Chart["Helm Chart Central (OCI)\ndecision-engine-runtime"] --> GitOps
    GitOps --> K8s["Pod Kubernetes\nmotor-credito-exemplo-runtime:8081"]
    CP -->|"Kafka hot-reload"| K8s
    GW["decision-gateway"] -->|"DNS automático"| K8s
```

## Estrutura do repositório (11 arquivos)

```text
.
├── .gitignore
├── README.md
├── engine.yaml                           # Contrato, tenant e políticas (4-olhos, auditoria LGPD, drift)
├── rules/
│   └── motor-credito-exemplo.json        # Tabela de decisão compatível com DecisionTableDefinition (US-030)
├── scenarios/
│   └── regressao.json                    # Cenários de regressão (US-020)
├── deploy/
│   ├── values-dev.yaml                   # Overrides DEV
│   ├── values-hml.yaml                   # Overrides HML
│   └── values-prod.yaml                  # Overrides PRD (tag imutável, DoNotSchedule, HPA, PDB, ServiceMonitor)
├── scripts/
│   ├── validate-engine.mjs               # Validação de contrato, regras, cenários, segurança e guardrails prod
│   └── sync-gitops-webhook.mjs           # Envio assinado HMAC-SHA256 ao Control Plane (US-030)
└── .github/workflows/
    └── motor-gitops-ci.yml               # Esteira CI + sync GitOps
```

## Como criar um novo motor a partir deste template

1. Ative **Settings → Template repository** neste repositório no GitHub.
2. No novo repositório gerado, ajuste `engineKey` em `engine.yaml`, renomeie `rules/motor-credito-exemplo.json` para `rules/<novo-engine-key>.json` e atualize `deploy/values-{dev,hml,prod}.yaml`.
3. Valide localmente:
   ```bash
   node scripts/validate-engine.mjs
   ```
4. Abra o PR e faça merge em `main`.

> **Para motor Apache KIE DMN:** use `engineType: APACHE_KIE_DMN`, substitua `rules/<engineKey>.json` por `rules/<engineKey>.dmn` e aponte `image.repository` para `kie-engine-runtime`.

## Conectando ao Control Plane (Webhook GitOps — `US-030`)

1. Cadastre a integração GitOps do tenant no Control Plane:
   ```bash
   curl -X PUT "$CONTROL_PLANE_URL/api/v1/gitops/configs/default" \
     -H "Content-Type: application/json" \
     -d '{
       "repositoryUrl": "https://github.com/Asabiel/motor-exemplo.git",
       "branch": "main",
       "pathPrefix": "rules/",
       "webhookSecretEnvVarName": "GITOPS_WEBHOOK_SECRET_MOTOR_EXEMPLO",
       "autoCreateChangeRequest": true,
       "enabled": true
     }'
   ```
2. Configure no GitHub (**Settings → Secrets and variables → Actions**):
   - **Variables:** `CONTROL_PLANE_URL`, `GITOPS_CONFIG_ID`
   - **Secrets:** `GITOPS_WEBHOOK_SECRET`

> Enquanto essas chaves não estiverem definidas, o job `sync-control-plane-gitops` conclui com aviso amigável no *Step Summary* sem quebrar a esteira.

## Onboarding no cluster pelo time de Plataforma (AKS / EKS)

O time dono do motor não precisa de `kubeconfig` nem acesso ao cluster. O repositório de infraestrutura da plataforma aponta ArgoCD ou Flux v2 para este repositório combinando com o Helm Chart central OCI:

- **Azure AKS (Flux v2):** criar `GitRepository` apontando para `https://github.com/Asabiel/motor-exemplo.git` + `HelmRelease` referenciando o chart OCI no ACR e `deploy/values-prod.yaml`. Segredos injetados via **Azure Key Vault CSI** e identidade via **Workload Identity** (`serviceAccount.annotations`).
- **AWS EKS (ArgoCD):** usar um `ApplicationSet` (SCM Provider filtrando repos `motor-*` que tenham `deploy/values-prod.yaml`) apontando para o chart OCI no ECR e o `values-prod.yaml` deste repo. Segredos injetados via **External Secrets Operator + AWS Secrets Manager** e identidade via **EKS Pod Identity / IRSA**.
