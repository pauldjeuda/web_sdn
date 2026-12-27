.PHONY: up down logs check test seed reset e2e contract gen-keys lab lab-down lab-test demo audit real-check real-plan real-contract
up:
	node scripts/bootstrap-env.mjs
	node scripts/gen-keys.mjs
	scripts/gen-local-cert.sh
	docker compose up --build -d
down:
	docker compose down
logs:
	docker compose logs -f --tail=100
check:
	npm run check
test:
	npm test
seed:
	npm run seed:demo
reset:
	docker compose down -v
e2e:
	npm run e2e
contract:
	npm run contract --workspace=@sdn/simulator
gen-keys:
	node scripts/gen-keys.mjs
lab:
	bash scripts/lab/real-lab.sh up
lab-test:
	bash scripts/lab/real-lab.sh test
lab-down:
	bash scripts/lab/real-lab.sh down
demo:
	bash -c 'set -a; . ./.env; set +a; npm run demo'
audit:
	npm audit --audit-level=high
real-check:
	bash scripts/real/check-host.sh
real-plan:
	bash scripts/real/install-all.sh --dry-run --skip-system
real-contract:
	bash -c 'set -a; . ./.env; set +a; CONTRACT_MUTATE=1 npm run contract:real'
