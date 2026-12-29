"""A reader for classic NetCDF files (CDF-1 and the 64-bit offset CDF-2).

Amber writes its trajectories (.nc) and restarts (.ncrst, often named .rst7) in this
format. Only reading is supported, and only what the format itself defines: no
dependency beyond numpy. Variables are read on demand, a record (a trajectory frame)
at a time, so a trajectory never has to fit in memory.
"""
from __future__ import annotations

import os
import struct
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

HEADER_READ = 64 * 1024  # bytes of the first read of a header, more only for one longer: a run may be hundreds of files
_ABSENT, _DIMENSION, _VARIABLE, _ATTRIBUTE = 0, 0x0A, 0x0B, 0x0C
_TYPES = {1: ">i1", 2: "S1", 3: ">i2", 4: ">i4", 5: ">f4", 6: ">f8"}


class NetCDFError(ValueError):
    """The file is not a classic NetCDF file, or it is damaged."""


@dataclass
class Variable:
    name: str
    dimensions: tuple[str, ...]
    shape: tuple[int, ...]  # without the record dimension, for a record variable
    dtype: np.dtype
    attributes: dict
    begin: int
    is_record: bool


@dataclass
class NetCDF:
    path: Path
    records: int
    dimensions: dict[str, int]  # the record dimension has length 0
    attributes: dict
    variables: dict[str, Variable] = field(default_factory=dict)
    record_size: int = 0

    @classmethod
    def open(cls, path: str | Path) -> "NetCDF":
        path = Path(path)
        with path.open("rb") as handle:
            total = os.fstat(handle.fileno()).st_size
            size = min(HEADER_READ, total)
            while True:
                handle.seek(0)
                reader = _Header(handle.read(size), path)
                try:
                    return reader.parse(cls, path)
                except _NeedMore:
                    # The whole file was read (or it ended early), or the header claims more than it holds.
                    if len(reader.data) >= total or len(reader.data) < size or reader.needed > total:
                        raise NetCDFError(f"{path}: truncated header") from None
                    size = min(total, max(size * 4, reader.needed))

    def read(self, name: str, record: int | None = None) -> np.ndarray:
        """A variable's values in native byte order; one record of a record variable, or all of it."""
        if name not in self.variables:
            raise KeyError(f"{self.path}: no variable {name!r}")
        var = self.variables[name]
        count = int(np.prod(var.shape)) if var.shape else 1
        with self.path.open("rb") as handle:
            if not var.is_record:
                handle.seek(var.begin)
                data = np.fromfile(handle, dtype=var.dtype, count=count)
                if data.size != count:
                    raise NetCDFError(f"{self.path}: variable {name!r} is truncated")
                return data.reshape(var.shape).astype(var.dtype.newbyteorder("="))
            indices = range(self.records) if record is None else [record]
            out = np.empty((len(indices), *var.shape), dtype=var.dtype.newbyteorder("="))
            for row, index in enumerate(indices):
                if not 0 <= index < self.records:
                    raise IndexError(f"{self.path}: record {index} out of range 0..{self.records - 1}")
                handle.seek(var.begin + index * self.record_size)
                data = np.fromfile(handle, dtype=var.dtype, count=count)
                if data.size != count:
                    raise NetCDFError(f"{self.path}: record {index} of {name!r} is truncated")
                out[row] = data.reshape(var.shape)
            return out[0] if record is not None else out

    def read_records(self, name: str, start: int, count: int) -> np.ndarray:
        """Records start .. start+count-1 of a record variable, (count, *shape), in native byte order.

        Only those records are read, with one open of the file.
        """
        var = self._record_variable(name, start, count)
        size = int(np.prod(var.shape)) if var.shape else 1
        out = np.empty((count, *var.shape), dtype=var.dtype.newbyteorder("="))
        with self.path.open("rb") as handle:
            if size * var.dtype.itemsize == self.record_size and count:  # records lie back to back
                handle.seek(var.begin + start * self.record_size)
                data = np.fromfile(handle, dtype=var.dtype, count=count * size)
                if data.size != count * size:
                    raise NetCDFError(f"{self.path}: records {start}..{start + count - 1} of {name!r} are truncated")
                out[...] = data.reshape(out.shape)
                return out
            for row in range(count):
                handle.seek(var.begin + (start + row) * self.record_size)
                data = np.fromfile(handle, dtype=var.dtype, count=size)
                if data.size != size:
                    raise NetCDFError(f"{self.path}: record {start + row} of {name!r} is truncated")
                out[row] = data.reshape(var.shape)
        return out

    def _record_variable(self, name: str, start: int, count: int) -> Variable:
        """The record variable name, which has records start .. start+count-1; else the error that says why not."""
        if name not in self.variables:
            raise KeyError(f"{self.path}: no variable {name!r}")
        var = self.variables[name]
        if not var.is_record:
            raise ValueError(f"{self.path}: {name!r} is not a record variable")
        if count < 0 or start < 0 or start + count > self.records:
            raise IndexError(f"{self.path}: records {start}..{start + count - 1} out of range 0..{self.records - 1}")
        return var

    def read_together(self, names: list[str], start: int, count: int) -> list[np.ndarray]:
        """Records start .. start+count-1 of several record variables, each as read_records gives it, with one read of
        the file, from the first byte wanted to the last: the records lie one after another. When what is wanted is
        less than half of a record, the variables are read one by one instead, and the rest of the file is not."""
        variables = [self._record_variable(name, start, count) for name in names]
        sizes = [(int(np.prod(var.shape)) if var.shape else 1) * var.dtype.itemsize for var in variables]
        if count and 2 * sum(sizes) >= self.record_size:
            first = min(var.begin for var in variables)
            end = max(var.begin + size for var, size in zip(variables, sizes)) + (count - 1) * self.record_size
            with self.path.open("rb") as handle:
                handle.seek(first + start * self.record_size)
                data = np.fromfile(handle, dtype=np.uint8, count=end - first)
            if data.size == end - first:
                return [self._picked(var, data, var.begin - first, count) for var in variables]
            # The file ends early: read one by one, the refusal names the variable and the record.
        return [self.read_records(name, start, count) for name in names]

    def _picked(self, var: Variable, data: np.ndarray, at: int, count: int) -> np.ndarray:
        """count records of var, (count, *shape), in native byte order, out of the file's bytes: the first at `at`."""
        strides, step = [], var.dtype.itemsize
        for length in reversed(var.shape):
            strides.insert(0, step)
            step *= length
        there = np.ndarray((count, *var.shape), var.dtype, data, at, (self.record_size, *strides))
        return there.astype(var.dtype.newbyteorder("="), order="C")

    def whole_records(self, name: str) -> int:
        """How many records of a record variable, from the first, the file is long enough to hold: by its size, nothing
        is read. In a file cut short, the number of the first record missing."""
        var = self.variables[name]
        size = (int(np.prod(var.shape)) if var.shape else 1) * var.dtype.itemsize
        return max(0, (self.path.stat().st_size - var.begin - size) // max(1, self.record_size) + 1)


class _NeedMore(Exception):
    pass


class _Header:
    def __init__(self, data: bytes, path: Path):
        self.data, self.path, self.at, self.needed = data, path, 0, 0

    def _take(self, size: int) -> bytes:
        end = self.at + size
        if end > len(self.data):
            self.needed = end
            raise _NeedMore
        chunk = self.data[self.at:end]
        self.at = end
        return chunk

    def _int(self) -> int:
        return struct.unpack(">i", self._take(4))[0]

    def _offset(self) -> int:
        return struct.unpack(">q", self._take(8))[0] if self.version == 2 else struct.unpack(">i", self._take(4))[0]

    def _name(self) -> str:
        size = self._int()
        text = self._take(size)
        self._take((4 - size % 4) % 4)
        return text.decode("utf-8", "replace")

    def _values(self, nc_type: int, count: int):
        if nc_type not in _TYPES:
            raise NetCDFError(f"{self.path}: unknown data type {nc_type}")
        dtype = np.dtype(_TYPES[nc_type])
        size = dtype.itemsize * count
        raw = self._take(size)
        self._take((4 - size % 4) % 4)
        if nc_type == 2:
            return raw.decode("utf-8", "replace").rstrip("\x00")
        values = np.frombuffer(raw, dtype=dtype).astype(dtype.newbyteorder("="))
        return values[0].item() if count == 1 else values

    def _attributes(self) -> dict:
        tag, count = self._int(), self._int()
        if tag == _ABSENT and count == 0:
            return {}
        if tag != _ATTRIBUTE:
            raise NetCDFError(f"{self.path}: malformed attribute list")
        out = {}
        for _ in range(count):
            name = self._name()
            nc_type, n = self._int(), self._int()
            out[name] = self._values(nc_type, n)
        return out

    def parse(self, cls, path: Path) -> NetCDF:
        self.at = 0
        magic = self._take(4)
        if magic[:3] != b"CDF" or magic[3] not in (1, 2):
            raise NetCDFError(f"{path}: not a classic NetCDF file (CDF-1 or CDF-2)")
        self.version = magic[3]
        records = self._int()
        if records < 0:
            raise NetCDFError(f"{path}: streaming record count is not supported")
        tag, count = self._int(), self._int()
        names, lengths = [], []
        if not (tag == _ABSENT and count == 0):
            if tag != _DIMENSION:
                raise NetCDFError(f"{path}: malformed dimension list")
            for _ in range(count):
                names.append(self._name())
                lengths.append(self._int())
        attributes = self._attributes()
        tag, count = self._int(), self._int()
        variables, sizes = {}, []
        if not (tag == _ABSENT and count == 0):
            if tag != _VARIABLE:
                raise NetCDFError(f"{path}: malformed variable list")
            for _ in range(count):
                name = self._name()
                dims = [self._int() for _ in range(self._int())]
                if any(not 0 <= d < len(names) for d in dims):
                    raise NetCDFError(f"{path}: variable {name!r} names an unknown dimension")
                var_attributes = self._attributes()
                nc_type = self._int()
                vsize = self._int()
                begin = self._offset()
                if nc_type not in _TYPES:
                    raise NetCDFError(f"{path}: variable {name!r} has unknown type {nc_type}")
                is_record = bool(dims) and lengths[dims[0]] == 0
                shape = tuple(lengths[d] for d in (dims[1:] if is_record else dims))
                variables[name] = Variable(name, tuple(names[d] for d in dims), shape, np.dtype(_TYPES[nc_type]),
                                           var_attributes, begin, is_record)
                if is_record:
                    sizes.append(vsize)
        result = cls(path, records, dict(zip(names, lengths)), attributes, variables)
        record_vars = [v for v in variables.values() if v.is_record]
        if len(record_vars) == 1:  # a single record variable is not padded
            v = record_vars[0]
            result.record_size = int(np.prod(v.shape) if v.shape else 1) * v.dtype.itemsize
        else:
            result.record_size = sum(sizes)
        return result
