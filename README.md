# Badminton Social Tracker

A full‑stack application to track people who owe money for badminton socials, calculate distributed costs, and estimate potential profits.

## Tech stack

- **Front‑end**: React (TypeScript) + Vite
- **Back‑end**: the ybc-socials Cloudflare Worker's JSON API (`/api`)
- **Storage**: Cloudflare D1, shared with the ybc-socials player sign-up and payments app

## Prerequisites

- **Node.js** 20+ (nvm recommended)
- **Terraform** 1.0+ ([install guide](https://developer.hashicorp.com/terraform/install))
- **AWS credentials** configured (see below)

### AWS credentials

Terraform needs AWS credentials to provision infrastructure. The easiest way is to use the AWS CLI profile:

```bash
# Install the AWS CLI if you haven't already
# https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html

# Configure your credentials (follow the prompts)
aws configure

# Or use a specific profile
export AWS_PROFILE=default
```

Terraform will pick up these credentials automatically. You can verify they work:

```bash
aws sts get-caller-identity
```

## Project layout

```
├── client/            # React front‑end (Vite)
├── server/            # Fastify back‑end
├── infrastructure/    # Terraform IaC
│   └── terraform/
├── data/              # Local JSON data files (git‑ignored in prod)
│   ├── socials.json   # List of all socials
│   └── {socialId}.json  # Payments for each social
└── README.md
```

## Local development

The client now uses the **ybc-socials** Cloudflare Worker as its backend (its JSON API at `/api`, backed by D1). The Fastify server in `server/` is no longer used by the client and is kept only until the AWS stack is retired.

### 1. Run the ybc-socials Worker (port 8787)

In a checkout of ybc-socials, set `HOST_USERNAME` and `HOST_PASSWORD` in `.dev.vars` (this is the dashboard login), then:

```bash
npm install
npm run db:migrate:local
npm run dev
```

### 2. Run the client (port 5173)

```bash
cd client && npm install && npm run dev
```

Vite proxies `/api` to `http://localhost:8787`, so no extra configuration is needed. Open `http://localhost:5173` and sign in with the `HOST_USERNAME` / `HOST_PASSWORD` from step 1.

### Pointing at a deployed Worker

Build with `VITE_API_URL` set to the Worker's API, e.g. `VITE_API_URL=https://<worker>.workers.dev/api npm run build`, and add the dashboard's address to the Worker's `API_ORIGINS`.

Players sign up and pay through each social's **Sign-up link** (the Worker's `/b/<token>` page); the dashboard's old self-register page has been removed.

## Terraform / AWS deployment

### 1. Navigate to the Terraform directory

```bash
cd infrastructure/terraform
```

### 2. Initialise

```bash
terraform init
```

### 3. Plan

```bash
terraform plan -var="environment=dev"
```

This shows you what Terraform will create/modify without making changes.

### 4. Apply

```bash
terraform apply -var="environment=dev"
```

Type `yes` when prompted. Terraform will provision the S3 bucket in your AWS account.

### Environments

| Variable         | Values   | Bucket name pattern        |
|------------------|----------|----------------------------|
| `environment`    | `dev`    | `yoyo-social-data-dev`     |
| `environment`    | `prod`   | `yoyo-social-data-prod`    |

### Destroy (dev only — be careful!)

```bash
terraform destroy -var="environment=dev"
```

## Deployment checklist

- [ ] AWS credentials configured and verified (`aws sts get-caller-identity`)
- [ ] `terraform init` run successfully
- [ ] `terraform plan` reviewed — no unexpected changes
- [ ] `terraform apply` executed for `dev` environment
- [ ] Server configured with `USE_S3=true` and correct `S3_BUCKET_NAME` / `AWS_REGION`
- [ ] Frontend API URL updated to point to the deployed backend

## API reference

Served by the ybc-socials Worker under `/api`. Everything except login and logout needs `Authorization: Bearer <token>`.

| Method   | Path                        | Description                  |
|----------|-----------------------------|------------------------------|
| `POST`   | `/auth/login`               | Get a token (`{ username, password }`) |
| `POST`   | `/auth/logout`              | No-op; the client forgets its token |
| `GET`    | `/socials`                  | List all socials             |
| `GET`    | `/socials/:id`              | Get social details           |
| `POST`   | `/socials`                  | Create a new social          |
| `PATCH`  | `/socials/:id`              | Update a social              |
| `DELETE` | `/socials/:id`              | Cancel a social              |
| `POST`   | `/socials/:id/payments`     | Add attendees                |
| `GET`    | `/payments`                 | List payments (filterable)   |
| `PATCH`  | `/payments/:id`             | Mark paid/unpaid, rename     |
| `DELETE` | `/payments/:id`             | Remove an attendee           |
