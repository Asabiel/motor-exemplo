# motor-exemplo — Motor Declarativo GitOps (Abordagem 1: Azure AKS / AWS EKS)

Exemplo completo e pronto para produção da **Abordagem 1 (GitOps Pull-Based)** para criar, configurar e subir um novo motor da **Plataforma Interna de Decisão** sem escrever código Java neste repositório.

- **Motor de exemplo:** `motor-credito-exemplo` (`NATIVE`, `tenantId: default`)
- **Imagem utilizada:** imagem oficial única da plataforma (`ghcr.io/plataforma-decisao/engine-runtime`)
- **Cloud-ready:** **Azure AKS** (Flux v2 nativo / ArgoCD) e **AWS EKS** (ArgoCD / Flux v2)
- **Descoberta automática:** o `Service` segue a convenção `<engineKey>-runtime` (`motor-credito-exemplo-runtime:8081`), descoberto automaticamente pelo `decision-gateway` com `GATEWAY_K8S_DNS_ENABLED=true`.

## Fluxo de ponta a ponta

```mermaid
flowchart LR
    Dev["Time / PR no GitHub"] --> CI["GitHub Actions\n(Valida contrato, regras, cenários, Helm e manifests)"]
    CI -->|"Merge em main"| CP["Control Plane\nWebhook GitOps HMAC (US-030)\n→ Draft / ChangeRequest"]
    Repo["GitHub Repo\n(Asabiel/motor-exemplo)"] -->|"Pull contínuo"| GitOps["ArgoCD ou Flux v2\n(dentro do AKS / EKS)"]
    GitOps --> K8s["Pod Kubernetes\nmotor-credito-exemplo-runtime:8081\n(HPA + PDB + ServiceMonitor)"]
    CP -->|"Kafka hot-reload"| K8s
    GW["decision-gateway"] -->|"DNS automático"| K8s
```

## Estrutura do repositório

```text
.
├── engine.yaml                           # Especificação do motor (contrato, políticas, tenant)
├── rules/
│   └── motor-credito-exemplo.json        # Tabela de decisão compatível com DecisionTableDefinition (US-030)
├── scenarios/
│   └── regressao.json                    # Cenários de regressão (US-020)
├── charts/
│   └── decision-engine-runtime/          # Helm Chart parametrizado (NATIVE e APACHE_KIE_DMN, RN-018)
├── deploy/
│   ├── values-dev.yaml                   # Overrides DEV (1 réplica, readinessRequireSnapshot: false)
│   ├── values-hml.yaml                   # Overrides HML (2 réplicas, HPA/PDB)
│   ├── values-prod.yaml                  # Overrides PRD (3+ réplicas, DoNotSchedule, HPA/PDB/ServiceMonitor)
│   ├── argocd/                           # Application DEV/PRD + ApplicationSet multi-motores
│   └── flux/                             # GitRepository + HelmRelease (Flux v2 / AKS Extension)
├── local/
│   ├── docker-compose.yml                # Sobe o runtime localmente na porta 8084
│   └── bootstrap-local.ps1               # Cadastra, testa regressão e publica v1 no Control Plane local
├── scripts/
│   ├── validate-engine.mjs               # Validador zero-dependência (Node 22)
│   └── sync-gitops-webhook.mjs           # Envia webhook assinado HMAC-SHA256 ao Control Plane
└── .github/workflows/
    └── motor-gitops-ci.yml               # Esteira CI/CD GitOps
```

## Como usar como Template para criar um novo motor

1. No GitHub, ative **Settings → Template repository** neste repositório (ou faça um clone).
2. Altere o `engineKey` em:
   - `engine.yaml`
   - renomeie `rules/motor-credito-exemplo.json` para `rules/<novo-engine-key>.json`
   - `deploy/values-{dev,hml,prod}.yaml`
   - `deploy/argocd/*.yaml` e `deploy/flux/*.yaml`
3. Valide localmente:
   ```bash
   node scripts/validate-engine.mjs
   helm lint charts/decision-engine-runtime --strict
   helm template meu-motor charts/decision-engine-runtime -f deploy/values-prod.yaml
   ```
4. Abra um PR → a esteira valida contrato, regras, cenários, Helm e manifests → após o merge em `main`, o ArgoCD/Flux sobe automaticamente o pod no cluster.

> **Para motor Apache KIE DMN:** troque `engineType: APACHE_KIE_DMN`, substitua `rules/<engineKey>.json` por `rules/<engineKey>.dmn` e aponte `image.repository` para `ghcr.io/plataforma-decisao/kie-engine-runtime`. O Helm Chart automaticamente ajusta o `Service` para `<engineKey>-kie-runtime` e os tópicos Kafka DMN.

## Conectando ao Control Plane (Webhook GitOps — `US-030`)

1. Cadastre a configuração GitOps do tenant no Control Plane:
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
2. Configure no repositório GitHub (**Settings → Secrets and variables → Actions**):
   - **Variables:** `CONTROL_PLANE_URL`, `GITOPS_CONFIG_ID`
   - **Secrets:** `GITOPS_WEBHOOK_SECRET` (mesmo valor configurado na variável de ambiente do Control Plane)

> Enquanto essas variáveis não estiverem configuradas, o job `sync-control-plane-gitops` conclui com aviso amigável no *Step Summary* sem falhar a esteira.

## Deploy em Cloud (Pull-Based: o GitHub Actions não precisa de `kubeconfig`)

### Azure AKS (Flux v2 nativo ou ArgoCD)
- **Flux v2 via extensão AKS:**
  ```bash
  az k8s-configuration flux create \
    --cluster-name <AKS_NAME> --resource-group <RG> \
    --name motor-credito-exemplo --namespace flux-system \
    --url https://github.com/Asabiel/motor-exemplo.git \
    --branch main --scope cluster \
    --kustomization name=motor path=./deploy/flux prune=true
  ```
- **Segredos:** use **Azure Key Vault Provider for Secrets Store CSI Driver** ou **External Secrets Operator** sincronizando a secret referenciada em `envFromSecrets` em `deploy/values-prod.yaml`.
- **Identidade:** anote o `serviceAccount` com `azure.workload.identity/client-id`.

### AWS EKS (ArgoCD ou Flux v2)
- **ArgoCD (motor único ou multi-motores automático):**
  ```bash
  kubectl apply -f deploy/argocd/application-prod.yaml
  # ou, para descobrir automaticamente todo repo `motor-*` da organização:
  kubectl apply -f deploy/argocd/applicationset-multi-motores.yaml
  ```
- **Segredos:** use **External Secrets Operator** conectado ao **AWS Secrets Manager** e popule `envFromSecrets`.
- **Identidade:** use **EKS Pod Identity** ou anote `eks.amazonaws.com/role-arn` em `serviceAccount.annotations`.

> Em ambos os clouds, nunca versione credenciais de Kafka, `APP_AUDIT_MASKING_SALT` ou tokens de conectores neste repositório.

## Testando localmente contra a `plataforma-decisao`

Com a infra local e o Control Plane (`http://localhost:8080`) no ar:

```powershell
# 1. Cadastra contrato, salva draft, roda análise estática, executa regressão e publica v1
.\local\bootstrap-local.ps1

# 2. Sobe o container isolado do motor na porta 8084
docker compose -f local/docker-compose.yml up -d

# 3. Avalia uma decisão real
Invoke-RestMethod -Uri 'http://localhost:8084/api/v1/evaluate' -Method POST -ContentType 'application/json' -Body '{
  "input": { "score": 800, "rendaMensal": 8000, "idade": 30, "restricaoCadastral": false, "cpf": "123.456.789-00" }
}'
```

## Garantias de Produção (`RN-018`)

O Helm Chart em `charts/decision-engine-runtime/` já vem com:
- `startupProbe` e `livenessProbe` em `/actuator/health/liveness`; `readinessProbe` em `/actuator/health/readiness` (`snapshotReadiness`).
- `RollingUpdate` zero-downtime (`maxUnavailable: 0`, `maxSurge: 1`) + `preStop` (`sleep 10`) + graceful shutdown (`30s`).
- `securityContext` não-root (`10001`), `readOnlyRootFilesystem: true`, `capabilities.drop: ["ALL"]`, `seccompProfile: RuntimeDefault` e `emptyDir` apenas em `/tmp`.
- `topologySpreadConstraints` multi-nó/AZ + `podAntiAffinity` + `PodDisruptionBudget` + `HorizontalPodAutoscaler` + `ServiceMonitor` (`/actuator/prometheus`).
