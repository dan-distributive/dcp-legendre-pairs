CC ?= cc
CFLAGS ?= -O3 -march=native -std=c11 -Wall -Wextra
OMP_PREFIX := $(shell brew --prefix libomp 2>/dev/null)
ifneq ($(OMP_PREFIX),)
  OMPFLAGS = -Xpreprocessor -fopenmp -I$(OMP_PREFIX)/include
  OMPLIBS = -L$(OMP_PREFIX)/lib -lomp
endif

all: lp9p lp9c

lp9p: lp9p.c
	$(CC) $(CFLAGS) $(OMPFLAGS) -o $@ $< -lm $(OMPLIBS)

lp9c: lp9c.c
	$(CC) $(CFLAGS) $(OMPFLAGS) -o $@ $< -lm $(OMPLIBS)

test: lp9p
	./test117.sh

# census: JS work function = lp9c byte for byte, and the relay's census mode end to end (about 1 minute)
census-test: lp9c
	node test-census.js ./lp9c
	node test-census-relay.js ./lp9c

clean:
	rm -f lp9p lp9c
