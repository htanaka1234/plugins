ARG BASE
FROM ${BASE}
COPY --chmod=0555 agy.py /usr/local/bin/agy
USER root
RUN sed -i 's/\r$//' /usr/local/bin/agy && chmod 0555 /usr/local/bin/agy
USER 10001:10001
