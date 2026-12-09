' Arranca el bot con el vigilante (se reinicia solo si se cae) sin ventana.
' Para el arranque automático se usa la copia de este archivo en la carpeta Inicio.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
sh.Run "wscript.exe """ & dir & "\vigilante.vbs""", 0, False
