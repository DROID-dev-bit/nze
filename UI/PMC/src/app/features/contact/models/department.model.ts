export interface DepartmentRequest
{    
    slNo:number;
    departmentname: string;  
}
export interface DepartmentResponse
{
    id:string;
    slNo:number;
    departmentname: string;  
}
export interface Department
{
    id:string;
    slNo:number;
    departmentname: string;  
}

export interface ViewedDepartmentInfo {
  id?: string | number;
  slNo: number;
  departmentName: string;
}

export interface EditDepartmentInfo {
  id?: string | number;
  slNo: number;
  departmentName: string;
}

