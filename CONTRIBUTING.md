# Helping with Vitrall

Thank you for thinking about it! The easiest way to help is to use Vitrall and tell me what goes wrong.

## If something looks odd

Open an issue. Tell me what you did, what you expected and what you saw. A picture helps, and so does the file or its PDB code if you can share it. Please do not post anything that is not public.

## If you want to change the code

Open an issue first, so that we can talk about it before you spend your time. Then run the tests:

```bash
cd tests && ../.venv/bin/python -m unittest
cd web && npm run check && npm test
```

## One thing about the licence

Vitrall is under the [AGPL 3](LICENSE). When you send me code, you keep your rights over it, you agree that it is published under that same licence, and you also allow me, Albert Plazas López, to release it under other licences in the future. I ask for this so that I can change the licence one day without having to look for everybody. If you do not agree, tell me and we will find another way.
