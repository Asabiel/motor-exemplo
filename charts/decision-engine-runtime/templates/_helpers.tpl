{{/*
Nome do Deployment/Service seguindo a convenção automática de DNS do decision-gateway:
- NATIVE: <engineKey>-runtime
- APACHE_KIE_DMN: <engineKey>-kie-runtime
*/}}
{{- define "decision-engine.serviceName" -}}
{{- if eq (upper .Values.engineType) "APACHE_KIE_DMN" -}}
{{- printf "%s-kie-runtime" .Values.engineKey | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-runtime" .Values.engineKey | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "decision-engine.selectorLabels" -}}
app.kubernetes.io/name: {{ include "decision-engine.serviceName" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "decision-engine.labels" -}}
{{ include "decision-engine.selectorLabels" . }}
app.kubernetes.io/component: execution-plane
app.kubernetes.io/part-of: plataforma-decisao
app.kubernetes.io/managed-by: {{ .Release.Service }}
plataforma-decisao.io/engine-key: {{ .Values.engineKey | quote }}
plataforma-decisao.io/engine-type: {{ upper .Values.engineType | quote }}
plataforma-decisao.io/tenant-id: {{ .Values.tenantId | quote }}
{{- end -}}

{{- define "decision-engine.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "decision-engine.serviceName" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}
