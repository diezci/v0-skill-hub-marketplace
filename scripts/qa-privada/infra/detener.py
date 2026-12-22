"""Elimina solo el entorno desechable de esta ejecución. Conserva los informes."""
import sys

sys.dont_write_bytecode = True
from recursos import cleanup, locked

if __name__ == "__main__":
    with locked():
        cleanup()
