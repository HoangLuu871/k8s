# Convenience targets for the fullstack capstone (module 10).
NS      ?= taskapp
REG     ?= ghcr.io/your-org
TAG     ?= 1.0.0

.PHONY: help cluster images load deploy status url logs clean

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

cluster: ## Create a local kind cluster
	kind create cluster --name k8s-course

images: ## Build the api + frontend images
	docker build -t $(REG)/taskapp-api:$(TAG) app/api
	docker build -t $(REG)/taskapp-frontend:$(TAG) app/frontend

load: ## Load images into the kind cluster (no registry needed)
	kind load docker-image $(REG)/taskapp-api:$(TAG) --name k8s-course
	kind load docker-image $(REG)/taskapp-frontend:$(TAG) --name k8s-course

deploy: ## Deploy the whole stack
	kubectl apply -k manifests/fullstack/

status: ## Show pods, services, ingress, hpa
	kubectl -n $(NS) get pods,svc,ingress,hpa

url: ## Print how to reach the app
	@echo "Add to /etc/hosts:  127.0.0.1 taskapp.local  (kind)  — then open http://taskapp.local"
	@echo "Or: kubectl -n $(NS) port-forward svc/frontend 8080:80"

logs: ## Tail the API logs
	kubectl -n $(NS) logs -l app=api -f --tail=100

clean: ## Delete the app
	kubectl delete -k manifests/fullstack/ || true
