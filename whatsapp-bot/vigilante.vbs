' Arranca el vigilante del bot sin ventana negra.
' Se puede poner en la carpeta de Inicio o llamar desde iniciar_oculto.vbs.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
sh.Run "cmd /c """ & dir & "\vigilante.bat""", 0, False
