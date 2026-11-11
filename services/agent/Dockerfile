FROM python:3.12.12-slim
WORKDIR /service
COPY pyproject.toml ./
RUN pip install --no-cache-dir fastapi==0.121.0 'uvicorn[standard]==0.38.0' pydantic==2.12.4
COPY sdn_agent ./sdn_agent
RUN useradd --system --uid 10001 sdnagent
USER 10001:10001
EXPOSE 8443
CMD ["uvicorn", "sdn_agent.main:app", "--host", "0.0.0.0", "--port", "8443"]
